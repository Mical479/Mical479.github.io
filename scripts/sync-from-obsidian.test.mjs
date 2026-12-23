import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { runSync, parseFrontmatter } from "./sync-from-obsidian.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCRIPT_PATH = path.join(__dirname, "sync-from-obsidian.mjs");
const RULES_PATH = path.join(__dirname, "desensitize-rules.json");

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function createWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "obsidian-sync-test-"));
  const vault = path.join(root, "vault");
  const blogDir = path.join(root, "blog");
  fs.mkdirSync(vault, { recursive: true });
  fs.mkdirSync(path.join(blogDir, "src", "content", "posts"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(blogDir, "public"), { recursive: true });
  return {
    root,
    vault,
    blogDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function writeNote(vault, relPath, content) {
  const fullPath = path.join(vault, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  return fullPath;
}

function writeImage(vault, relPath) {
  const fullPath = path.join(vault, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, TINY_PNG);
  return fullPath;
}

test("strict opt-in: skips status: published / 已发布 without blog: true and skips .obsidian/assets dirs", () => {
  const ws = createWorkspace();
  try {
    writeNote(
      ws.vault,
      "private-published-en.md",
      `---\ntitle: Private EN\nstatus: published\ndate: 2026-12-20\n---\nPrivate body.`
    );
    writeNote(
      ws.vault,
      "private-published-zh.md",
      `---\ntitle: Private ZH\nstatus: 已发布\ndate: 2026-12-20\n---\nPrivate body.`
    );
    writeNote(
      ws.vault,
      "string-blog-true.md",
      `---\ntitle: String Blog Flag\nblog: "true"\ndate: 2026-12-20\n---\nShould not export.`
    );
    writeNote(
      ws.vault,
      "uppercase-blog-true.md",
      `---\ntitle: Uppercase Blog Flag\nblog: True\ndate: 2026-12-20\n---\nShould not export.`
    );
    writeNote(
      ws.vault,
      ".obsidian/ignored.md",
      `---\ntitle: Ignored\nblog: true\n---\nHidden dir.`
    );
    writeNote(
      ws.vault,
      "assets/ignored.md",
      `---\ntitle: Ignored Asset Note\nblog: true\n---\nAsset dir.`
    );
    writeNote(
      ws.vault,
      "2026-12-23-public-note.md",
      `---\ntitle: Public Note\nblog: true\ndate: 2026-12-23\nsummary: Public summary\n---\nHello public world.`
    );

    const res = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: false,
      dryRun: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].slug, "public-note");
    assert.equal(res.skipped.length, 4);
  } finally {
    ws.cleanup();
  }
});

test("frontmatter mapping, image copying/rewriting, wikilinks, fenced code preservation, and callouts", () => {
  const ws = createWorkspace();
  try {
    writeImage(ws.vault, "notes/assets/arch-diagram.png");
    writeImage(ws.vault, "assets/cover-banner.png");
    writeImage(ws.vault, "notes/local-pic.jpg");

    writeNote(
      ws.vault,
      "notes/2026-12-23-system-design.md",
      `---
title: "系统架构笔记"
blog: true
date: 2026-12-23
updated: 2026-12-24
summary: "关于缓存与消息队列的公开总结"
category: 后端架构
tags:
  - "#系统设计"
  - 分布式
  - 后端架构
featured: true
draft: false
cover: cover-banner.png
---

> [!NOTE]
> 这是一段 Obsidian Callout 提示。

参考 [[内部笔记|缓存设计模式]] 以及 [[消息队列选型]]。

行内代码 \`[[InlineCodeLink]]\` 与 \`![[not-an-image.png]]\` 不应被改写。

![[arch-diagram.png|架构总览]]
![局部截图](./local-pic.jpg)

\`\`\`md
[[FencedCodeLink|KeepMe]]
![[fenced-missing.png]]
\`\`\`
`
    );

    // Dry-run first: must NOT write files
    const dryRes = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: false,
      dryRun: true,
    });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.writtenPosts.length, 0);
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "system-design.md")
      ),
      false
    );

    // Apply mode: writes post & images
    const applyRes = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.writtenPosts.length, 1);
    assert.equal(applyRes.writtenAssets.length, 3);

    const outPostPath = path.join(
      ws.blogDir,
      "src",
      "content",
      "posts",
      "system-design.md"
    );
    const outContent = fs.readFileSync(outPostPath, "utf8");
    const parsedOut = parseFrontmatter(outContent);

    assert.equal(parsedOut.data.title, "系统架构笔记");
    assert.equal(parsedOut.data.pubDatetime, "2026-12-23T00:00:00+08:00");
    assert.equal(parsedOut.data.modDatetime, "2026-12-24T00:00:00+08:00");
    assert.equal(parsedOut.data.description, "关于缓存与消息队列的公开总结");
    assert.deepEqual(parsedOut.data.tags, ["系统设计", "分布式", "后端架构"]);
    assert.equal(parsedOut.data.featured, true);
    assert.equal(parsedOut.data.draft, false);
    assert.equal(
      parsedOut.data.ogImage,
      "/images/posts/system-design/cover-banner.png"
    );
    assert.equal(parsedOut.data.blog, undefined);

    assert.match(outContent, /> \[!NOTE\]/);
    assert.match(outContent, /参考 缓存设计模式 以及 消息队列选型。/);
    assert.match(outContent, /`\[\[InlineCodeLink\]\]`/);
    assert.match(
      outContent,
      /!\[架构总览\]\(\/images\/posts\/system-design\/arch-diagram\.png\)/
    );
    assert.match(
      outContent,
      /!\[局部截图\]\(\/images\/posts\/system-design\/local-pic\.jpg\)/
    );
    assert.match(outContent, /\[\[FencedCodeLink\|KeepMe\]\]/);
    assert.match(outContent, /!\[\[fenced-missing\.png\]\]/);

    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "system-design",
          "arch-diagram.png"
        )
      ),
      true
    );
    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "system-design",
          "local-pic.jpg"
        )
      ),
      true
    );
    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "system-design",
          "cover-banner.png"
        )
      ),
      true
    );
  } finally {
    ws.cleanup();
  }
});

test("fail-closed on missing image: exits non-zero and writes zero files even if another post is clean", () => {
  const ws = createWorkspace();
  try {
    writeNote(
      ws.vault,
      "good-post.md",
      `---\ntitle: Good Post\nblog: true\ndate: 2026-12-23\nsummary: Clean\n---\nAll clean.`
    );
    writeNote(
      ws.vault,
      "bad-image-post.md",
      `---\ntitle: Bad Image\nblog: true\ndate: 2026-12-23\nsummary: Missing asset\n---\n![[does-not-exist.png]]`
    );

    const proc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--vault", ws.vault, "--blog-dir", ws.blogDir, "--apply"],
      { encoding: "utf8" }
    );

    assert.notEqual(proc.status, 0);
    assert.match(proc.stderr, /missing-image/);
    assert.equal(
      fs.readdirSync(path.join(ws.blogDir, "src", "content", "posts")).length,
      0
    );
  } finally {
    ws.cleanup();
  }
});

test("fail-closed on secrets: blocks, redacts raw token in output, and writes zero files", () => {
  const ws = createWorkspace();
  try {
    const fakeGithubToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
    const fakeApiKey = "sk-" + "projTestSecretKey1234567890abcd";
    writeNote(
      ws.vault,
      "clean-post.md",
      `---\ntitle: Clean Post\nblog: true\ndate: 2026-12-23\nsummary: Clean\n---\nSafe content.`
    );
    writeNote(
      ws.vault,
      "secret-post.md",
      `---\ntitle: Secret Post\nblog: true\ndate: 2026-12-23\nsummary: Contains secrets\n---\nToken: ${fakeGithubToken}\nKey: ${fakeApiKey}\n`
    );

    const proc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--vault", ws.vault, "--blog-dir", ws.blogDir, "--apply"],
      { encoding: "utf8" }
    );

    assert.notEqual(proc.status, 0);
    assert.match(proc.stderr, /secret-github-pat/);
    assert.match(proc.stderr, /secret-api-key-sk/);
    assert.match(proc.stderr, /\[REDACTED:secret-github-pat\]/);
    assert.equal(proc.stderr.includes(fakeGithubToken), false);
    assert.equal(proc.stdout.includes(fakeGithubToken), false);
    assert.equal(proc.stderr.includes(fakeApiKey), false);
    assert.equal(
      fs.readdirSync(path.join(ws.blogDir, "src", "content", "posts")).length,
      0
    );
  } finally {
    ws.cleanup();
  }
});

test("fail-closed on work email, local home path, internal IP, and internal terms", () => {
  const ws = createWorkspace();
  try {
    writeNote(
      ws.vault,
      "work-leak.md",
      `---
title: Work Leak
blog: true
date: 2026-12-23
summary: Leak test
---
Contact: alice@ttcadvisory.com or bob@xiaohongshu.com
Local path: /Users/exampleuser/Documents/notes
Server: 10.24.18.9 and 192.168.1.10 and 120.48.12.34
Tools: openmai, mai-agent, yssh, ysql
`
    );

    const res = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });

    assert.equal(res.ok, false);
    const ruleIds = new Set(res.errors.map(e => e.ruleId));
    assert.equal(ruleIds.has("pii-work-email-domain"), true);
    assert.equal(ruleIds.has("pii-local-home-path"), true);
    assert.equal(ruleIds.has("net-internal-ip"), true);
    assert.equal(ruleIds.has("work-internal-terms"), true);
    assert.equal(res.writtenPosts.length, 0);
    assert.equal(
      fs.readdirSync(path.join(ws.blogDir, "src", "content", "posts")).length,
      0
    );
  } finally {
    ws.cleanup();
  }
});

test("single-file mode (--file) and extended secret patterns (JWT, PEM, AWS, Slack, Bearer, password)", () => {
  const ws = createWorkspace();
  try {
    const singleOk = writeNote(
      ws.vault,
      "single.md",
      `---\ntitle: Single File Post\nblog: true\ndate: 2026-12-23\nsummary: OK\n---\nClean single note.`
    );
    const okRes = runSync({
      vault: ws.vault,
      file: singleOk,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.writtenPosts.length, 1);

    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456_xyz";
    const awsKey = "AKIA" + "IOSFODNN7EXAMPLE";
    const slackTok = "xoxb-" + "1234567890-abcdef";
    const singleBad = writeNote(
      ws.vault,
      "bad-secrets.md",
      `---\ntitle: Extended Secrets\nblog: true\ndate: 2026-12-23\nsummary: Bad\n---\n${jwt} ${awsKey}\n${slackTok}\nAuthorization: Bearer supersecrettoken1234567890\npassword: mySecretPass99\n-----BEGIN RSA PRIVATE KEY-----\n`
    );

    const badRes = runSync({
      vault: ws.vault,
      file: singleBad,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: false,
      dryRun: true,
    });
    assert.equal(badRes.ok, false);
    const ids = new Set(badRes.errors.map(e => e.ruleId));
    assert.equal(ids.has("secret-jwt"), true);
    assert.equal(ids.has("secret-aws-access-key"), true);
    assert.equal(ids.has("secret-slack-token"), true);
    assert.equal(ids.has("secret-bearer-token"), true);
    assert.equal(ids.has("secret-credential-assignment"), true);
    assert.equal(ids.has("secret-private-key-block"), true);
    for (const err of badRes.errors) {
      assert.equal(err.snippet.includes(jwt), false);
      assert.equal(err.snippet.includes(awsKey), false);
      assert.equal(err.snippet.includes(slackTok), false);
    }
  } finally {
    ws.cleanup();
  }
});

test("dry-run reports stale managed posts and stale assets without deleting files or modifying manifest", () => {
  const ws = createWorkspace();
  try {
    writeImage(ws.vault, "assets/keep.png");
    writeImage(ws.vault, "assets/old-pic.png");
    writeImage(ws.vault, "assets/retired-cover.png");

    writeNote(
      ws.vault,
      "keep-post.md",
      `---\ntitle: Keep Post\nblog: true\ndate: 2026-12-23\nsummary: Keep\n---\n![[keep.png]]\n![[old-pic.png]]`
    );
    writeNote(
      ws.vault,
      "retired-post.md",
      `---\ntitle: Retired Post\nblog: true\ndate: 2026-12-23\nsummary: Retired\n---\n![[retired-cover.png]]`
    );

    const initialApply = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(initialApply.ok, true);

    const manifestPath = path.join(ws.blogDir, "scripts", "sync-manifest.json");
    const manifestBefore = fs.readFileSync(manifestPath, "utf8");

    // Unpublish retired-post and remove old-pic.png reference from keep-post
    writeNote(
      ws.vault,
      "retired-post.md",
      `---\ntitle: Retired Post\nblog: false\ndate: 2026-12-23\nsummary: Retired\n---\nNo longer public.`
    );
    writeNote(
      ws.vault,
      "keep-post.md",
      `---\ntitle: Keep Post\nblog: true\ndate: 2026-12-23\nsummary: Keep\n---\n![[keep.png]]`
    );

    const dryRes = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: false,
      dryRun: true,
    });

    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.prunedPosts.length, 0);
    assert.equal(dryRes.prunedAssets.length, 0);
    assert.equal(dryRes.stalePosts.length, 1);
    assert.equal(dryRes.stalePosts[0].slug, "retired-post");
    assert.equal(
      dryRes.stalePosts[0].postFile,
      "src/content/posts/retired-post.md"
    );
    assert.equal(
      dryRes.stalePosts[0].assetDir,
      "public/images/posts/retired-post"
    );
    assert.deepEqual(dryRes.stalePosts[0].assets, ["retired-cover.png"]);
    assert.equal(dryRes.staleAssets.length, 1);
    assert.equal(dryRes.staleAssets[0].slug, "keep-post");
    assert.equal(dryRes.staleAssets[0].filename, "old-pic.png");

    // CLI dry-run output check
    const proc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--vault", ws.vault, "--blog-dir", ws.blogDir, "--dry-run"],
      { encoding: "utf8" }
    );
    assert.equal(proc.status, 0);
    assert.match(proc.stdout, /Planned prune: 1 post\(s\), 1 stale asset\(s\)/);
    assert.match(proc.stdout, /retired-post\.md/);
    assert.match(proc.stdout, /old-pic\.png/);

    // Files and manifest remain completely untouched
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "retired-post.md")
      ),
      true
    );
    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "retired-post",
          "retired-cover.png"
        )
      ),
      true
    );
    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "keep-post",
          "old-pic.png"
        )
      ),
      true
    );
    assert.equal(fs.readFileSync(manifestPath, "utf8"), manifestBefore);
  } finally {
    ws.cleanup();
  }
});

test("apply auto-prunes unpublished managed posts and asset dirs while preserving unmanaged manual posts", () => {
  const ws = createWorkspace();
  try {
    writeImage(ws.vault, "assets/cover-a.png");
    writeImage(ws.vault, "assets/cover-b.png");

    writeNote(
      ws.vault,
      "managed-a.md",
      `---\ntitle: Managed A\nblog: true\ndate: 2026-12-23\nsummary: A\n---\n![[cover-a.png]]`
    );
    writeNote(
      ws.vault,
      "managed-b.md",
      `---\ntitle: Managed B\nblog: true\ndate: 2026-12-23\nsummary: B\n---\n![[cover-b.png]]`
    );

    // Create a manual post NOT registered in sync-manifest.json
    const manualPostPath = path.join(
      ws.blogDir,
      "src",
      "content",
      "posts",
      "manual-handcrafted-post.md"
    );
    const manualAssetPath = path.join(
      ws.blogDir,
      "public",
      "images",
      "posts",
      "manual-handcrafted-post",
      "manual.png"
    );
    fs.writeFileSync(manualPostPath, "---\ntitle: Manual\n---\nHandcrafted.", "utf8");
    fs.mkdirSync(path.dirname(manualAssetPath), { recursive: true });
    fs.writeFileSync(manualAssetPath, TINY_PNG);

    const firstApply = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(firstApply.ok, true);

    // Remove managed-b from vault
    fs.unlinkSync(path.join(ws.vault, "managed-b.md"));

    const secondApply = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(secondApply.ok, true);
    assert.equal(secondApply.prunedPosts.length, 1);
    assert.equal(secondApply.prunedAssets.length, 1);

    // managed-b post & asset dir are deleted
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "managed-b.md")
      ),
      false
    );
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "public", "images", "posts", "managed-b")
      ),
      false
    );

    // managed-a remains
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "managed-a.md")
      ),
      true
    );

    // Unmanaged manual post & asset remain untouched
    assert.equal(fs.existsSync(manualPostPath), true);
    assert.equal(fs.existsSync(manualAssetPath), true);

    // Manifest is updated to only contain managed-a
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(ws.blogDir, "scripts", "sync-manifest.json"),
        "utf8"
      )
    );
    assert.deepEqual(Object.keys(manifest.posts), ["managed-a"]);
  } finally {
    ws.cleanup();
  }
});

test("--file mode and --no-prune never prune other managed posts and merge new entries into manifest", () => {
  const ws = createWorkspace();
  try {
    writeNote(
      ws.vault,
      "post-one.md",
      `---\ntitle: Post One\nblog: true\ndate: 2026-12-23\nsummary: One\n---\nOne.`
    );
    writeNote(
      ws.vault,
      "post-two.md",
      `---\ntitle: Post Two\nblog: true\ndate: 2026-12-23\nsummary: Two\n---\nTwo.`
    );

    // Sync full vault initially
    const initRes = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(initRes.ok, true);

    // Add a third note and sync ONLY via --file mode
    const postThreePath = writeNote(
      ws.vault,
      "post-three.md",
      `---\ntitle: Post Three\nblog: true\ndate: 2026-12-23\nsummary: Three\n---\nThree.`
    );
    const singleFileProc = spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "--vault",
        ws.vault,
        "--file",
        postThreePath,
        "--blog-dir",
        ws.blogDir,
        "--apply",
      ],
      { encoding: "utf8" }
    );
    assert.equal(singleFileProc.status, 0);

    // post-one and post-two still exist, and manifest merged post-three
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "post-one.md")
      ),
      true
    );
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "post-two.md")
      ),
      true
    );
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "post-three.md")
      ),
      true
    );
    const manifestAfterFile = JSON.parse(
      fs.readFileSync(
        path.join(ws.blogDir, "scripts", "sync-manifest.json"),
        "utf8"
      )
    );
    assert.deepEqual(Object.keys(manifestAfterFile.posts), [
      "post-one",
      "post-three",
      "post-two",
    ]);

    // Now unpublish post-two and run full vault sync with --no-prune
    writeNote(
      ws.vault,
      "post-two.md",
      `---\ntitle: Post Two\nblog: false\ndate: 2026-12-23\nsummary: Two\n---\nUnpublished.`
    );
    const noPruneProc = spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "--vault",
        ws.vault,
        "--blog-dir",
        ws.blogDir,
        "--apply",
        "--no-prune",
      ],
      { encoding: "utf8" }
    );
    assert.equal(noPruneProc.status, 0);
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "src", "content", "posts", "post-two.md")
      ),
      true
    );
    const manifestAfterNoPrune = JSON.parse(
      fs.readFileSync(
        path.join(ws.blogDir, "scripts", "sync-manifest.json"),
        "utf8"
      )
    );
    assert.deepEqual(Object.keys(manifestAfterNoPrune.posts), [
      "post-one",
      "post-three",
      "post-two",
    ]);
  } finally {
    ws.cleanup();
  }
});

test("fail-closed gate prevents both writes and pruning when any candidate triggers secret, missing-image, or unsupported-embed errors", () => {
  const ws = createWorkspace();
  try {
    writeImage(ws.vault, "assets/existing.png");
    writeNote(
      ws.vault,
      "existing-managed.md",
      `---\ntitle: Existing Managed\nblog: true\ndate: 2026-12-23\nsummary: Existing\n---\n![[existing.png]]`
    );

    const initRes = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(initRes.ok, true);

    const manifestPath = path.join(ws.blogDir, "scripts", "sync-manifest.json");
    const manifestSnapshot = fs.readFileSync(manifestPath, "utf8");

    // Unpublish existing-managed (would normally be pruned)
    writeNote(
      ws.vault,
      "existing-managed.md",
      `---\ntitle: Existing Managed\nblog: false\ndate: 2026-12-23\nsummary: Existing\n---\nPrivate.`
    );

    const badCases = [
      {
        name: "secret",
        body: `Leaked key: sk-projTestSecretKey1234567890abcd`,
        expectedRule: "secret-api-key-sk",
      },
      {
        name: "missing-image",
        body: `![[missing-pic.png]]`,
        expectedRule: "missing-image",
      },
      {
        name: "unsupported-embed",
        body: `![[diagram.excalidraw]]`,
        expectedRule: "unsupported-embed",
      },
    ];

    for (const tc of badCases) {
      const badPath = writeNote(
        ws.vault,
        "new-candidate.md",
        `---\ntitle: Bad ${tc.name}\nblog: true\ndate: 2026-12-23\nsummary: Bad\n---\n${tc.body}\n`
      );

      const res = runSync({
        vault: ws.vault,
        file: null,
        blogDir: ws.blogDir,
        rulesPath: RULES_PATH,
        apply: true,
        dryRun: false,
      });

      assert.equal(res.ok, false);
      assert.equal(
        res.errors.some(e => e.ruleId === tc.expectedRule),
        true
      );
      assert.equal(res.writtenPosts.length, 0);
      assert.equal(res.prunedPosts.length, 0);
      assert.equal(res.prunedAssets.length, 0);

      // Existing managed post, asset, and manifest must NOT be pruned or modified
      assert.equal(
        fs.existsSync(
          path.join(
            ws.blogDir,
            "src",
            "content",
            "posts",
            "existing-managed.md"
          )
        ),
        true
      );
      assert.equal(
        fs.existsSync(
          path.join(
            ws.blogDir,
            "public",
            "images",
            "posts",
            "existing-managed",
            "existing.png"
          )
        ),
        true
      );
      assert.equal(
        fs.existsSync(
          path.join(ws.blogDir, "src", "content", "posts", "new-candidate.md")
        ),
        false
      );
      assert.equal(fs.readFileSync(manifestPath, "utf8"), manifestSnapshot);

      fs.unlinkSync(badPath);
    }
  } finally {
    ws.cleanup();
  }
});

test("updating a managed post and removing old images auto-prunes stale assets and cleans empty asset dir", () => {
  const ws = createWorkspace();
  try {
    writeImage(ws.vault, "assets/v1.png");
    writeImage(ws.vault, "assets/v2.png");

    writeNote(
      ws.vault,
      "evolving-post.md",
      `---\ntitle: Evolving Post\nblog: true\ndate: 2026-12-23\nsummary: V1\n---\n![[v1.png]]\n![[v2.png]]`
    );

    const first = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(first.ok, true);

    // Drop v1.png, keep v2.png
    writeNote(
      ws.vault,
      "evolving-post.md",
      `---\ntitle: Evolving Post\nblog: true\ndate: 2026-12-23\nsummary: V2\n---\n![[v2.png]]`
    );

    const second = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(second.ok, true);
    assert.equal(second.prunedPosts.length, 0);
    assert.equal(second.prunedAssets.length, 1);
    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "evolving-post",
          "v1.png"
        )
      ),
      false
    );
    assert.equal(
      fs.existsSync(
        path.join(
          ws.blogDir,
          "public",
          "images",
          "posts",
          "evolving-post",
          "v2.png"
        )
      ),
      true
    );

    // Drop all remaining images -> v2.png pruned and empty dir removed
    writeNote(
      ws.vault,
      "evolving-post.md",
      `---\ntitle: Evolving Post\nblog: true\ndate: 2026-12-23\nsummary: V3\n---\nText only now.`
    );
    const third = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(third.ok, true);
    assert.equal(third.prunedAssets.length, 1);
    assert.equal(
      fs.existsSync(
        path.join(ws.blogDir, "public", "images", "posts", "evolving-post")
      ),
      false
    );
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(ws.blogDir, "scripts", "sync-manifest.json"),
        "utf8"
      )
    );
    assert.deepEqual(manifest.posts["evolving-post"].assets, []);
  } finally {
    ws.cleanup();
  }
});

test("unsupported-embed blocks .excalidraw, .canvas, .pdf (case-insensitive, with anchor/alias) but ignores inline and fenced code", () => {
  const ws = createWorkspace();
  try {
    writeNote(
      ws.vault,
      "embed-bad.md",
      `---
title: Embed Bad
blog: true
date: 2026-12-23
summary: Embed check
---
![[arch.excalidraw]]
![[boards/board.CANVAS|Architecture Board]]
![[docs/spec.PDF#page=3|Spec Doc]]
`
    );

    const badProc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--vault", ws.vault, "--blog-dir", ws.blogDir, "--apply"],
      { encoding: "utf8" }
    );
    assert.notEqual(badProc.status, 0);
    assert.match(badProc.stderr, /\[unsupported-embed\]/);
    assert.match(
      badProc.stderr,
      /Unsupported Obsidian embed \(\.excalidraw\): arch\.excalidraw\. Export to PNG\/SVG before publishing\./
    );
    assert.match(
      badProc.stderr,
      /Unsupported Obsidian embed \(\.canvas\): boards\/board\.CANVAS\. Export to PNG\/SVG before publishing\./
    );
    assert.match(
      badProc.stderr,
      /Unsupported Obsidian embed \(\.pdf\): docs\/spec\.PDF#page=3\. Export to PNG\/SVG before publishing\./
    );
    assert.equal(
      fs.readdirSync(path.join(ws.blogDir, "src", "content", "posts")).length,
      0
    );

    // Replace with code-only examples -> must pass
    writeNote(
      ws.vault,
      "embed-bad.md",
      `---
title: Embed Code Only
blog: true
date: 2026-12-23
summary: Code examples only
---
Inline examples: \`![[arch.excalidraw]]\`, \`![[board.canvas|Board]]\`, \`![[doc.pdf#page=1]]\`.

\`\`\`markdown
![[arch.excalidraw]]
![[board.CANVAS|Board]]
![[doc.PDF]]
\`\`\`
`
    );

    const okRes = runSync({
      vault: ws.vault,
      file: null,
      blogDir: ws.blogDir,
      rulesPath: RULES_PATH,
      apply: true,
      dryRun: false,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.errors.length, 0);
    assert.equal(okRes.writtenPosts.length, 1);
  } finally {
    ws.cleanup();
  }
});
