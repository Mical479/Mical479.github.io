#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BLOG_DIR = path.resolve(__dirname, "..");
const DEFAULT_VAULT_DIR = path.join(os.homedir(), "Documents", "my_knowledge");
const DEFAULT_RULES_PATH = path.join(__dirname, "desensitize-rules.json");

const SKIP_NOTE_DIRS = new Set([".obsidian", ".git", "node_modules", "assets"]);
const SKIP_ASSET_DIRS = new Set([".obsidian", ".git", "node_modules"]);
const MANIFEST_REL_PATH = path.join("scripts", "sync-manifest.json");
const UNSUPPORTED_EMBED_EXTENSIONS = new Set([
  ".excalidraw",
  ".canvas",
  ".pdf",
]);
const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".avif",
  ".bmp",
]);

function toPosixPath(inputPath) {
  return String(inputPath).split(path.sep).join("/");
}

function isPathStrictlyInside(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function assertSafeTargetPath(targetPath, rootDir, label) {
  if (!isPathStrictlyInside(targetPath, rootDir)) {
    throw new Error(
      `Unsafe ${label} path outside allowed directory: ${targetPath}`
    );
  }
}

export function loadManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) {
    return { version: 1, posts: {} };
  }
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const posts =
    raw && typeof raw === "object" && raw.posts && typeof raw.posts === "object"
      ? raw.posts
      : {};
  return {
    version: typeof raw?.version === "number" ? raw.version : 1,
    posts,
  };
}

function saveManifest(manifestPath, postsMap) {
  const sortedPosts = {};
  for (const slug of Object.keys(postsMap).sort()) {
    sortedPosts[slug] = postsMap[slug];
  }
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ version: 1, posts: sortedPosts }, null, 2)}\n`,
    "utf8"
  );
}

function buildManifestEntry(candidate, blogDir) {
  return {
    sourceFile: toPosixPath(candidate.relFile),
    postFile: toPosixPath(path.relative(blogDir, candidate.targetPostPath)),
    assetDir: toPosixPath(path.relative(blogDir, candidate.targetAssetDir)),
    assets: candidate.assets.map(a => a.targetFilename).sort(),
  };
}

function collectFilesRecursive(dirPath) {
  const files = [];
  if (!fs.existsSync(dirPath)) return files;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFilesRecursive(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files.sort();
}

function removeEmptyDirIfInside(dirPath, allowedRoot) {
  if (!isPathStrictlyInside(dirPath, allowedRoot)) return;
  if (!fs.existsSync(dirPath)) return;
  if (!fs.statSync(dirPath).isDirectory()) return;
  if (fs.readdirSync(dirPath).length === 0) {
    fs.rmdirSync(dirPath);
  }
}

function expandHome(inputPath) {
  if (!inputPath) return inputPath;
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function parseArgs(argv) {
  const options = {
    vault: DEFAULT_VAULT_DIR,
    file: null,
    blogDir: DEFAULT_BLOG_DIR,
    rulesPath: DEFAULT_RULES_PATH,
    apply: false,
    dryRun: true,
    prune: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--apply") {
      options.apply = true;
      options.dryRun = false;
    } else if (arg === "--dry-run") {
      options.apply = false;
      options.dryRun = true;
    } else if (arg === "--no-prune") {
      options.prune = false;
    } else if (arg === "--vault") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --vault");
      options.vault = path.resolve(expandHome(val));
    } else if (arg.startsWith("--vault=")) {
      options.vault = path.resolve(expandHome(arg.slice("--vault=".length)));
    } else if (arg === "--file") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --file");
      options.file = path.resolve(expandHome(val));
    } else if (arg.startsWith("--file=")) {
      options.file = path.resolve(expandHome(arg.slice("--file=".length)));
    } else if (arg === "--blog-dir") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --blog-dir");
      options.blogDir = path.resolve(expandHome(val));
    } else if (arg.startsWith("--blog-dir=")) {
      options.blogDir = path.resolve(expandHome(arg.slice("--blog-dir=".length)));
    } else if (arg === "--rules") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --rules");
      options.rulesPath = path.resolve(expandHome(val));
    } else if (arg.startsWith("--rules=")) {
      options.rulesPath = path.resolve(expandHome(arg.slice("--rules=".length)));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    const quote = trimmed[0];
    const inner = trimmed.slice(1, -1);
    if (quote === '"') {
      return inner
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    }
    return inner.replace(/''/g, "'");
  }
  return trimmed;
}

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && raw[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (
      ch === "#" &&
      !inSingle &&
      !inDouble &&
      (i === 0 || /\s/.test(raw[i - 1]))
    ) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function parseYamlValue(raw) {
  const cleaned = stripInlineComment(raw);
  if (cleaned === "") return "";
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (cleaned === "null" || cleaned === "~") return null;

  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    const inner = cleaned.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let current = "";
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
        current += ch;
      } else if (ch === '"' && !inSingle && inner[i - 1] !== "\\") {
        inDouble = !inDouble;
        current += ch;
      } else if (ch === "," && !inSingle && !inDouble) {
        items.push(unquoteYamlScalar(current));
        current = "";
      } else {
        current += ch;
      }
    }
    if (current.trim() !== "") {
      items.push(unquoteYamlScalar(current));
    }
    return items;
  }

  return unquoteYamlScalar(cleaned);
}

export function parseFrontmatter(content) {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return { hasFrontmatter: false, data: {}, body: normalized };
  }

  const lines = normalized.split("\n");
  let endIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---" || lines[i].trim() === "...") {
      endIndex = i;
      break;
    }
  }

  if (endIndex === -1) {
    return { hasFrontmatter: false, data: {}, body: normalized };
  }

  const fmLines = lines.slice(1, endIndex);
  const body = lines.slice(endIndex + 1).join("\n");
  const data = {};

  let currentArrayKey = null;
  let currentBlockKey = null;
  let currentBlockLines = [];

  const flushBlock = () => {
    if (currentBlockKey !== null) {
      data[currentBlockKey] = currentBlockLines.join("\n").trim();
      currentBlockKey = null;
      currentBlockLines = [];
    }
  };

  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i];

    if (currentBlockKey !== null) {
      if (/^\s+/.test(line) || line.trim() === "") {
        currentBlockLines.push(line.replace(/^\s{2}/, ""));
        continue;
      } else {
        flushBlock();
      }
    }

    if (line.trim() === "" || line.trim().startsWith("#")) {
      continue;
    }

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentArrayKey !== null) {
      if (!Array.isArray(data[currentArrayKey])) {
        data[currentArrayKey] = [];
      }
      data[currentArrayKey].push(parseYamlValue(listMatch[1]));
      continue;
    }

    currentArrayKey = null;

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      continue;
    }

    const [, key, rawVal] = kvMatch;
    const trimmedVal = rawVal.trim();

    if (trimmedVal === "|" || trimmedVal === ">") {
      currentBlockKey = key;
      currentBlockLines = [];
      continue;
    }

    if (trimmedVal === "") {
      data[key] = [];
      currentArrayKey = key;
      continue;
    }

    data[key] = parseYamlValue(rawVal);
  }

  flushBlock();

  return { hasFrontmatter: true, data, body };
}

function yamlEscapeString(str) {
  return JSON.stringify(String(str));
}

function normalizeDateToIso(value, fallbackDate) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" && value.trim() !== "") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return `${trimmed}T00:00:00+08:00`;
    }
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
      const isoBase = trimmed.replace(" ", "T");
      const withSec = isoBase.length === 16 ? `${isoBase}:00` : isoBase;
      return `${withSec}+08:00`;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return trimmed;
    }
  }
  return fallbackDate ? fallbackDate.toISOString() : null;
}

export function sanitizeSlug(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^\d{4}-\d{2}-\d{2}[-_\s]+/, "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

  return cleaned || "untitled-post";
}

function sanitizeAssetFilename(rawFilename) {
  const ext = path.extname(rawFilename).toLowerCase();
  const base = path.basename(rawFilename, path.extname(rawFilename));
  const safeBase = base
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._\u4e00-\u9fff-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${safeBase || "image"}${ext}`;
}

function normalizeTags(tagsVal, categoryVal) {
  const collected = [];
  const pushVal = val => {
    if (Array.isArray(val)) {
      for (const item of val) pushVal(item);
    } else if (typeof val === "string") {
      for (const piece of val.split(",")) {
        const cleaned = piece.trim().replace(/^#+/, "").trim();
        if (cleaned) collected.push(cleaned);
      }
    }
  };

  pushVal(tagsVal);
  pushVal(categoryVal);

  const unique = [];
  const seen = new Set();
  for (const tag of collected) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(tag);
    }
  }

  return unique.length > 0 ? unique : ["others"];
}

function deriveDescription(body, title) {
  const lines = body.split("\n");
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    if (
      trimmed.startsWith("#") ||
      trimmed.startsWith(">") ||
      trimmed.startsWith("![") ||
      trimmed.startsWith("|") ||
      trimmed === "---"
    ) {
      continue;
    }
    const plain = trimmed
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .trim();
    if (plain) {
      return plain.length > 160 ? `${plain.slice(0, 157)}...` : plain;
    }
  }
  return title;
}

function walkVaultNotes(vaultDir) {
  const notes = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_NOTE_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        notes.push(path.join(dir, entry.name));
      }
    }
  }
  walk(vaultDir);
  return notes.sort();
}

function buildVaultImageIndex(vaultDir) {
  const index = new Map();
  if (!vaultDir || !fs.existsSync(vaultDir)) return index;

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_ASSET_DIRS.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (IMAGE_EXTENSIONS.has(ext)) {
          const key = entry.name.toLowerCase();
          if (!index.has(key)) {
            index.set(key, fullPath);
          }
        }
      }
    }
  }

  walk(vaultDir);
  return index;
}

function resolveVaultImage(rawTarget, noteDir, vaultDir, imageIndex) {
  const decodedTarget = (() => {
    try {
      return decodeURIComponent(rawTarget.trim());
    } catch {
      return rawTarget.trim();
    }
  })();

  const strippedTarget = decodedTarget.replace(/^<|>$/g, "").split("#")[0].trim();
  if (!strippedTarget) return null;

  const baseName = path.basename(strippedTarget);
  const candidates = [
    path.resolve(noteDir, strippedTarget),
    ...(vaultDir ? [path.resolve(vaultDir, strippedTarget)] : []),
    path.resolve(noteDir, "assets", strippedTarget),
    path.resolve(noteDir, "assets", baseName),
    path.resolve(noteDir, "..", "assets", strippedTarget),
    path.resolve(noteDir, "..", "assets", baseName),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  const fallback = imageIndex.get(baseName.toLowerCase());
  if (fallback && fs.existsSync(fallback)) {
    return fallback;
  }

  return null;
}

function isExternalOrRootPath(target) {
  return /^(https?:\/\/|data:|mailto:|\/)/i.test(target.trim());
}

function isImagePath(target) {
  const clean = target.split("#")[0].split("?")[0].trim();
  return IMAGE_EXTENSIONS.has(path.extname(clean).toLowerCase());
}

function getUnsupportedEmbedExtension(target) {
  const clean = target.split("#")[0].split("?")[0].trim().toLowerCase();
  if (clean.endsWith(".excalidraw.md")) {
    return ".excalidraw";
  }
  const ext = path.extname(clean);
  return UNSUPPORTED_EMBED_EXTENSIONS.has(ext) ? ext : null;
}

function transformLineOutsideInlineCode(line, transformText) {
  let result = "";
  let buffer = "";
  let i = 0;

  while (i < line.length) {
    if (line[i] === "`") {
      if (buffer) {
        result += transformText(buffer);
        buffer = "";
      }
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === "`") {
        ticks++;
      }
      const delimiter = "`".repeat(ticks);
      const closeIndex = line.indexOf(delimiter, i + ticks);
      if (closeIndex === -1) {
        result += line.slice(i);
        break;
      }
      result += line.slice(i, closeIndex + ticks);
      i = closeIndex + ticks;
    } else {
      buffer += line[i];
      i++;
    }
  }

  if (buffer) {
    result += transformText(buffer);
  }

  return result;
}

function registerAsset(sourcePath, slug, assetMap, usedNames) {
  if (assetMap.has(sourcePath)) {
    return assetMap.get(sourcePath);
  }

  const initialName = sanitizeAssetFilename(path.basename(sourcePath));
  const ext = path.extname(initialName);
  const stem = path.basename(initialName, ext);

  let finalName = initialName;
  let counter = 2;
  while (usedNames.has(finalName.toLowerCase())) {
    finalName = `${stem}-${counter}${ext}`;
    counter++;
  }
  usedNames.add(finalName.toLowerCase());

  const publicUrl = `/images/posts/${slug}/${finalName}`;
  const entry = { sourcePath, targetFilename: finalName, publicUrl };
  assetMap.set(sourcePath, entry);
  return entry;
}

function transformMarkdownBody({
  body,
  slug,
  noteDir,
  vaultDir,
  relFile,
  imageIndex,
  assetMap,
  usedAssetNames,
  errors,
  frontmatterLineOffset,
}) {
  const lines = body.split("\n");
  const outLines = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNo = frontmatterLineOffset + idx + 1;
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);

    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      outLines.push(line);
      continue;
    }

    if (inFence) {
      outLines.push(line);
      continue;
    }

    const transformed = transformLineOutsideInlineCode(line, segment => {
      // 1. Rewrite Obsidian image embeds: ![[path/img.png]] or ![[path/img.png|alt]]
      let updated = segment.replace(/!\[\[([^\]]+)\]\]/g, (full, inner) => {
        const pipeIdx = inner.indexOf("|");
        const rawTarget = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim();
        const rawAlias = pipeIdx === -1 ? "" : inner.slice(pipeIdx + 1).trim();

        const unsupportedExt = getUnsupportedEmbedExtension(rawTarget);
        if (unsupportedExt) {
          errors.push({
            file: relFile,
            line: lineNo,
            ruleId: "unsupported-embed",
            snippet: `Unsupported Obsidian embed (${unsupportedExt}): ${rawTarget}. Export to PNG/SVG before publishing.`,
          });
          return full;
        }

        if (!isImagePath(rawTarget)) {
          return full;
        }

        const resolved = resolveVaultImage(
          rawTarget,
          noteDir,
          vaultDir,
          imageIndex
        );
        if (!resolved) {
          errors.push({
            file: relFile,
            line: lineNo,
            ruleId: "missing-image",
            snippet: `Missing local image reference: ${rawTarget}`,
          });
          return full;
        }

        const asset = registerAsset(resolved, slug, assetMap, usedAssetNames);
        const isDimensionOnly = /^\d+(x\d+)?$/i.test(rawAlias);
        const altText =
          rawAlias && !isDimensionOnly
            ? rawAlias
            : path.basename(rawTarget, path.extname(rawTarget));
        return `![${altText}](${asset.publicUrl})`;
      });

      // 2. Rewrite relative Markdown images: ![alt](./path/img.png "title")
      updated = updated.replace(
        /!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)(\s+"[^"]*")?\)/g,
        (full, alt, rawTarget, titlePart = "") => {
          const cleanTarget = rawTarget.replace(/^<|>$/g, "").trim();
          if (isExternalOrRootPath(cleanTarget)) {
            return full;
          }

          const resolved = resolveVaultImage(
            cleanTarget,
            noteDir,
            vaultDir,
            imageIndex
          );
          if (!resolved) {
            errors.push({
              file: relFile,
              line: lineNo,
              ruleId: "missing-image",
              snippet: `Missing local image reference: ${cleanTarget}`,
            });
            return full;
          }

          const asset = registerAsset(resolved, slug, assetMap, usedAssetNames);
          return `![${alt}](${asset.publicUrl}${titlePart || ""})`;
        }
      );

      // 3. Rewrite internal wikilinks [[Note|Alias]] -> Alias, [[Note]] -> Note
      updated = updated.replace(/(?<!!)\[\[([^\]]+)\]\]/g, (_, inner) => {
        const pipeIdx = inner.indexOf("|");
        if (pipeIdx !== -1) {
          return inner.slice(pipeIdx + 1).trim();
        }
        const hashIdx = inner.indexOf("#");
        const target = hashIdx !== -1 ? inner.slice(0, hashIdx) : inner;
        return target.trim();
      });

      return updated;
    });

    outLines.push(transformed);
  }

  return outLines.join("\n");
}

function buildAstroFrontmatter({
  rawFm,
  body,
  sourcePath,
  slug,
  noteDir,
  vaultDir,
  relFile,
  imageIndex,
  assetMap,
  usedAssetNames,
  errors,
}) {
  const fileStem = path
    .basename(sourcePath, ".md")
    .replace(/^\d{4}-\d{2}-\d{2}[-_\s]+/, "");
  const title =
    typeof rawFm.title === "string" && rawFm.title.trim()
      ? rawFm.title.trim()
      : fileStem;

  const dateFromNameMatch = path
    .basename(sourcePath, ".md")
    .match(/^(\d{4}-\d{2}-\d{2})/);
  const fallbackDate = dateFromNameMatch
    ? new Date(`${dateFromNameMatch[1]}T00:00:00+08:00`)
    : fs.statSync(sourcePath).mtime;

  const pubRaw = rawFm.pubDatetime ?? rawFm.date ?? rawFm.publishedAt;
  const pubDatetime = normalizeDateToIso(pubRaw, fallbackDate);

  const modRaw = rawFm.modDatetime ?? rawFm.updated ?? rawFm.updatedAt;
  const modDatetime =
    modRaw !== undefined && modRaw !== null && String(modRaw).trim() !== ""
      ? normalizeDateToIso(modRaw, null)
      : null;

  const rawDesc = rawFm.description ?? rawFm.summary;
  const description =
    typeof rawDesc === "string" && rawDesc.trim()
      ? rawDesc.trim()
      : deriveDescription(body, title);

  const tags = normalizeTags(rawFm.tags, rawFm.category ?? rawFm.categories);

  let ogImage = null;
  const rawCover = rawFm.ogImage ?? rawFm.cover;
  if (typeof rawCover === "string" && rawCover.trim()) {
    const coverStr = rawCover.trim().replace(/^!?\[\[([^\]]+)\]\]$/, "$1").split("|")[0].trim();
    if (isExternalOrRootPath(coverStr)) {
      ogImage = coverStr;
    } else {
      const resolved = resolveVaultImage(
        coverStr,
        noteDir,
        vaultDir,
        imageIndex
      );
      if (!resolved) {
        errors.push({
          file: relFile,
          line: 1,
          ruleId: "missing-image",
          snippet: `Missing local cover/ogImage reference: ${coverStr}`,
        });
      } else {
        const asset = registerAsset(resolved, slug, assetMap, usedAssetNames);
        ogImage = asset.publicUrl;
      }
    }
  }

  const lines = ["---"];
  lines.push(`title: ${yamlEscapeString(title)}`);
  if (typeof rawFm.author === "string" && rawFm.author.trim()) {
    lines.push(`author: ${yamlEscapeString(rawFm.author.trim())}`);
  }
  lines.push(`pubDatetime: ${pubDatetime}`);
  if (modDatetime) {
    lines.push(`modDatetime: ${modDatetime}`);
  }
  lines.push(`description: ${yamlEscapeString(description)}`);
  lines.push("tags:");
  for (const tag of tags) {
    lines.push(`  - ${yamlEscapeString(tag)}`);
  }
  if (typeof rawFm.featured === "boolean") {
    lines.push(`featured: ${rawFm.featured}`);
  }
  if (typeof rawFm.draft === "boolean") {
    lines.push(`draft: ${rawFm.draft}`);
  }
  if (ogImage) {
    lines.push(`ogImage: ${yamlEscapeString(ogImage)}`);
  }
  if (typeof rawFm.canonicalURL === "string" && rawFm.canonicalURL.trim()) {
    lines.push(`canonicalURL: ${yamlEscapeString(rawFm.canonicalURL.trim())}`);
  }
  if (typeof rawFm.hideEditPost === "boolean") {
    lines.push(`hideEditPost: ${rawFm.hideEditPost}`);
  }
  if (typeof rawFm.hideToc === "boolean") {
    lines.push(`hideToc: ${rawFm.hideToc}`);
  }
  if (typeof rawFm.timezone === "string" && rawFm.timezone.trim()) {
    lines.push(`timezone: ${yamlEscapeString(rawFm.timezone.trim())}`);
  }
  lines.push("---");

  return lines.join("\n");
}

export function loadDesensitizeRules(rulesPath = DEFAULT_RULES_PATH) {
  const raw = JSON.parse(fs.readFileSync(rulesPath, "utf8"));
  const allDefs = [
    ...(Array.isArray(raw.secretRules) ? raw.secretRules : []),
    ...(Array.isArray(raw.workAndPiiRules) ? raw.workAndPiiRules : []),
  ];

  return allDefs.map(rule => ({
    id: rule.id,
    description: rule.description || rule.id,
    regex: new RegExp(
      rule.pattern,
      rule.flags && rule.flags.includes("g")
        ? rule.flags
        : `${rule.flags || ""}g`
    ),
  }));
}

function redactAllMatchesOnLine(line, rules) {
  let masked = line;
  for (const rule of rules) {
    const freshRegex = new RegExp(rule.regex.source, rule.regex.flags);
    masked = masked.replace(freshRegex, `[REDACTED:${rule.id}]`);
  }
  return masked;
}

function buildRedactedSnippet(line, rules, ruleId) {
  const maskedLine = redactAllMatchesOnLine(line, rules);
  const marker = `[REDACTED:${ruleId}]`;
  const idx = maskedLine.indexOf(marker);
  if (idx === -1) {
    return marker;
  }
  const start = Math.max(0, idx - 20);
  const end = Math.min(maskedLine.length, idx + marker.length + 20);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < maskedLine.length ? "..." : "";
  return `${prefix}${maskedLine.slice(start, end).trim()}${suffix}`;
}

export function scanContent(content, rules, relFile) {
  const findings = [];
  const lines = content.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of rules) {
      const scanRegex = new RegExp(rule.regex.source, rule.regex.flags);
      let match;
      while ((match = scanRegex.exec(line)) !== null) {
        findings.push({
          file: relFile,
          line: i + 1,
          ruleId: rule.id,
          snippet: buildRedactedSnippet(line, rules, rule.id),
        });
        if (match[0].length === 0) {
          scanRegex.lastIndex++;
        }
      }
    }
  }

  return findings;
}

export function runSync(options) {
  const rules = loadDesensitizeRules(options.rulesPath);

  let noteFiles = [];
  let vaultRoot = options.vault;

  if (options.file) {
    if (!fs.existsSync(options.file)) {
      throw new Error(`Input file not found: ${options.file}`);
    }
    noteFiles = [options.file];
    if (!fs.existsSync(vaultRoot)) {
      vaultRoot = path.dirname(options.file);
    }
  } else {
    if (!fs.existsSync(vaultRoot)) {
      throw new Error(`Obsidian vault not found: ${vaultRoot}`);
    }
    noteFiles = walkVaultNotes(vaultRoot);
  }

  const imageIndex = buildVaultImageIndex(vaultRoot);
  const skipped = [];
  const candidates = [];
  const errors = [];
  const seenSlugs = new Map();

  for (const filePath of noteFiles) {
    const relFile = path.relative(vaultRoot, filePath) || path.basename(filePath);
    const rawContent = fs.readFileSync(filePath, "utf8");
    const parsed = parseFrontmatter(rawContent);

    // Strict opt-in: ONLY boolean true on `blog` key (case-sensitive YAML `blog: true`).
    if (!parsed.hasFrontmatter || parsed.data.blog !== true) {
      skipped.push(relFile);
      continue;
    }

    const noteDir = path.dirname(filePath);
    const rawSlug =
      typeof parsed.data.slug === "string" && parsed.data.slug.trim()
        ? parsed.data.slug.trim()
        : path.basename(filePath, ".md");
    const slug = sanitizeSlug(rawSlug);

    if (seenSlugs.has(slug)) {
      errors.push({
        file: relFile,
        line: 1,
        ruleId: "duplicate-slug",
        snippet: `Duplicate slug "${slug}" (already claimed by ${seenSlugs.get(slug)})`,
      });
      continue;
    }
    seenSlugs.set(slug, relFile);

    const assetMap = new Map();
    const usedAssetNames = new Set();

    const fmLineCount = rawContent
      .replace(/\r\n/g, "\n")
      .split("\n")
      .findIndex((line, i) => i > 0 && (line.trim() === "---" || line.trim() === "..."));
    const frontmatterLineOffset = fmLineCount > 0 ? fmLineCount + 1 : 0;

    const transformedBody = transformMarkdownBody({
      body: parsed.body,
      slug,
      noteDir,
      vaultDir: vaultRoot,
      relFile,
      imageIndex,
      assetMap,
      usedAssetNames,
      errors,
      frontmatterLineOffset,
    });

    const frontmatterBlock = buildAstroFrontmatter({
      rawFm: parsed.data,
      body: transformedBody,
      sourcePath: filePath,
      slug,
      noteDir,
      vaultDir: vaultRoot,
      relFile,
      imageIndex,
      assetMap,
      usedAssetNames,
      errors,
    });

    const finalMarkdown = `${frontmatterBlock}\n\n${transformedBody.replace(/^\n+/, "")}`;
    const scanHits = scanContent(finalMarkdown, rules, relFile);
    errors.push(...scanHits);

    candidates.push({
      relFile,
      sourcePath: filePath,
      slug,
      targetPostPath: path.join(
        options.blogDir,
        "src",
        "content",
        "posts",
        `${slug}.md`
      ),
      targetAssetDir: path.join(
        options.blogDir,
        "public",
        "images",
        "posts",
        slug
      ),
      assets: Array.from(assetMap.values()),
      finalMarkdown,
    });
  }

  // Fail-closed: if ANY candidate produced an error, write ZERO files and prune ZERO files.
  if (errors.length > 0) {
    return {
      ok: false,
      mode: options.apply ? "apply" : "dry-run",
      writtenPosts: [],
      writtenAssets: [],
      stalePosts: [],
      staleAssets: [],
      prunedPosts: [],
      prunedAssets: [],
      candidates,
      skipped,
      errors,
    };
  }

  const shouldPrune = !options.file && options.prune !== false;
  const manifestPath = path.join(options.blogDir, MANIFEST_REL_PATH);
  const postsRoot = path.resolve(options.blogDir, "src", "content", "posts");
  const assetsRoot = path.resolve(options.blogDir, "public", "images", "posts");
  const manifest = loadManifest(manifestPath);

  const stalePosts = [];
  const staleAssets = [];

  if (shouldPrune) {
    const candidateBySlug = new Map(candidates.map(c => [c.slug, c]));
    const manifestSlugs = Object.keys(manifest.posts).sort();

    for (const slug of manifestSlugs) {
      const entry = manifest.posts[slug] || {};
      const postFile =
        typeof entry.postFile === "string" && entry.postFile.trim()
          ? entry.postFile.trim()
          : `src/content/posts/${slug}.md`;
      const assetDir =
        typeof entry.assetDir === "string" && entry.assetDir.trim()
          ? entry.assetDir.trim()
          : `public/images/posts/${slug}`;
      const entryAssets = Array.isArray(entry.assets)
        ? entry.assets.filter(a => typeof a === "string" && a.trim() !== "")
        : [];

      if (!candidateBySlug.has(slug)) {
        stalePosts.push({
          slug,
          sourceFile:
            typeof entry.sourceFile === "string" ? entry.sourceFile : "",
          postFile,
          assetDir,
          assets: entryAssets,
        });
      } else {
        const candidate = candidateBySlug.get(slug);
        const newAssetNames = new Set(
          candidate.assets.map(a => a.targetFilename)
        );
        const resolvedAssetDir = path.resolve(options.blogDir, assetDir);
        const knownAssets = new Set(entryAssets);

        if (
          isPathStrictlyInside(resolvedAssetDir, assetsRoot) &&
          fs.existsSync(resolvedAssetDir) &&
          fs.statSync(resolvedAssetDir).isDirectory()
        ) {
          for (const dirent of fs.readdirSync(resolvedAssetDir, {
            withFileTypes: true,
          })) {
            if (dirent.isFile()) {
              knownAssets.add(dirent.name);
            }
          }
        }

        for (const filename of Array.from(knownAssets).sort()) {
          if (!newAssetNames.has(filename)) {
            const resolvedAssetPath = path.resolve(resolvedAssetDir, filename);
            assertSafeTargetPath(resolvedAssetPath, assetsRoot, "stale asset");
            staleAssets.push({
              slug,
              filename,
              assetPath: toPosixPath(
                path.relative(options.blogDir, resolvedAssetPath)
              ),
            });
          }
        }
      }
    }
  }

  const writtenPosts = [];
  const writtenAssets = [];
  const prunedPosts = [];
  const prunedAssets = [];

  if (options.apply) {
    if (shouldPrune) {
      for (const stale of stalePosts) {
        assertSafeTargetPath(
          path.resolve(options.blogDir, stale.postFile),
          postsRoot,
          "managed post"
        );
        assertSafeTargetPath(
          path.resolve(options.blogDir, stale.assetDir),
          assetsRoot,
          "managed asset directory"
        );
      }
      for (const staleAsset of staleAssets) {
        assertSafeTargetPath(
          path.resolve(options.blogDir, staleAsset.assetPath),
          assetsRoot,
          "stale asset"
        );
      }
    }

    for (const candidate of candidates) {
      fs.mkdirSync(path.dirname(candidate.targetPostPath), { recursive: true });
      fs.writeFileSync(candidate.targetPostPath, candidate.finalMarkdown, "utf8");
      writtenPosts.push(candidate.targetPostPath);

      if (candidate.assets.length > 0) {
        fs.mkdirSync(candidate.targetAssetDir, { recursive: true });
        for (const asset of candidate.assets) {
          const destPath = path.join(
            candidate.targetAssetDir,
            asset.targetFilename
          );
          fs.copyFileSync(asset.sourcePath, destPath);
          writtenAssets.push(destPath);
        }
      }
    }

    if (shouldPrune) {
      for (const stale of stalePosts) {
        const resolvedPostPath = path.resolve(options.blogDir, stale.postFile);
        if (
          fs.existsSync(resolvedPostPath) &&
          fs.statSync(resolvedPostPath).isFile()
        ) {
          fs.unlinkSync(resolvedPostPath);
          prunedPosts.push(resolvedPostPath);
          removeEmptyDirIfInside(path.dirname(resolvedPostPath), postsRoot);
        }

        const resolvedAssetDir = path.resolve(options.blogDir, stale.assetDir);
        if (
          fs.existsSync(resolvedAssetDir) &&
          fs.statSync(resolvedAssetDir).isDirectory()
        ) {
          const removedFiles = collectFilesRecursive(resolvedAssetDir);
          fs.rmSync(resolvedAssetDir, { recursive: true, force: true });
          prunedAssets.push(...removedFiles);
        }
      }

      const touchedAssetDirs = new Set();
      for (const staleAsset of staleAssets) {
        const resolvedAssetPath = path.resolve(
          options.blogDir,
          staleAsset.assetPath
        );
        if (
          fs.existsSync(resolvedAssetPath) &&
          fs.statSync(resolvedAssetPath).isFile()
        ) {
          fs.unlinkSync(resolvedAssetPath);
          prunedAssets.push(resolvedAssetPath);
        }
        touchedAssetDirs.add(path.dirname(resolvedAssetPath));
      }

      for (const dirPath of touchedAssetDirs) {
        removeEmptyDirIfInside(dirPath, assetsRoot);
      }

      const nextPosts = {};
      for (const candidate of candidates) {
        nextPosts[candidate.slug] = buildManifestEntry(
          candidate,
          options.blogDir
        );
      }
      saveManifest(manifestPath, nextPosts);
    } else if (candidates.length > 0) {
      const nextPosts = { ...manifest.posts };
      for (const candidate of candidates) {
        nextPosts[candidate.slug] = buildManifestEntry(
          candidate,
          options.blogDir
        );
      }
      saveManifest(manifestPath, nextPosts);
    }
  }

  return {
    ok: true,
    mode: options.apply ? "apply" : "dry-run",
    writtenPosts,
    writtenAssets,
    stalePosts,
    staleAssets,
    prunedPosts,
    prunedAssets,
    candidates,
    skipped,
    errors: [],
  };
}

function printUsage() {
  console.log(`Usage: node scripts/sync-from-obsidian.mjs [options]

Options:
  --dry-run           Preview sync and run desensitization gate without writing files (default)
  --apply             Write validated posts and image assets into the blog repository
  --no-prune          Disable automatic pruning of unpublished managed posts and stale assets
  --vault <dir>       Obsidian vault directory (default: ~/Documents/my_knowledge)
  --file <path>       Process a single Markdown note (pruning is always disabled)
  --blog-dir <dir>    Target Astro blog directory (default: repository root)
  --rules <path>      Desensitization rules JSON (default: scripts/desensitize-rules.json)
  -h, --help          Show this help message
`);
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (options.help) {
    printUsage();
    process.exit(0);
  }

  let result;
  try {
    result = runSync(options);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (!result.ok) {
    console.error(
      `[BLOCKED] Desensitization/validation failed with ${result.errors.length} issue(s). Zero files were written or pruned.`
    );
    for (const err of result.errors) {
      console.error(`  - ${err.file}:${err.line} [${err.ruleId}] ${err.snippet}`);
    }
    process.exit(1);
  }

  const modeLabel = result.mode === "apply" ? "APPLY" : "DRY-RUN";
  console.log(
    `[${modeLabel}] Passed validation: ${result.candidates.length} post(s) matched (blog: true), ${result.skipped.length} note(s) skipped.`
  );
  for (const post of result.candidates) {
    const relTarget = toPosixPath(
      path.relative(options.blogDir, post.targetPostPath)
    );
    console.log(
      `  - ${post.relFile} -> ${relTarget} (${post.assets.length} image asset(s))`
    );
  }

  if (result.mode === "dry-run") {
    if (result.stalePosts.length > 0 || result.staleAssets.length > 0) {
      console.log(
        `[DRY-RUN] Planned prune: ${result.stalePosts.length} post(s), ${result.staleAssets.length} stale asset(s).`
      );
      for (const stale of result.stalePosts) {
        console.log(
          `  - prune post: ${stale.postFile} (asset dir: ${stale.assetDir})`
        );
      }
      for (const staleAsset of result.staleAssets) {
        console.log(`  - prune stale asset: ${staleAsset.assetPath}`);
      }
    }
  } else {
    console.log(
      `[APPLY] Written: ${result.writtenPosts.length} post(s), ${result.writtenAssets.length} asset(s). Pruned: ${result.prunedPosts.length} post(s), ${result.prunedAssets.length} asset(s).`
    );
    for (const prunedPost of result.prunedPosts) {
      console.log(
        `  - pruned post: ${toPosixPath(path.relative(options.blogDir, prunedPost))}`
      );
    }
    for (const prunedAsset of result.prunedAssets) {
      console.log(
        `  - pruned asset: ${toPosixPath(path.relative(options.blogDir, prunedAsset))}`
      );
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
