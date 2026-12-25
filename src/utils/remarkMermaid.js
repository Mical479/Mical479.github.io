/**
 * Remark plugin that intercepts ```mermaid fenced code blocks before Shiki
 * highlights them, emitting a semantic figure container with escaped raw
 * diagram source for lazy client-side rendering and theme-aware re-rendering.
 */

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function detectDiagramKind(source) {
  const firstLine = String(source)
    .split("\n")
    .map(l => l.trim())
    .find(l => l && !l.startsWith("%%"));
  if (!firstLine) return "mermaid";
  const token = firstLine.split(/[\s({]/)[0];
  return token ? `mermaid · ${token}` : "mermaid";
}

export const remarkMermaid = () => tree => {
  const transform = node => {
    if (!Array.isArray(node.children)) return;

    node.children = node.children.map(child => {
      if (
        child.type === "code" &&
        typeof child.lang === "string" &&
        child.lang.toLowerCase() === "mermaid"
      ) {
        const raw = child.value ?? "";
        const escaped = escapeHtml(raw);
        const label = escapeHtml(detectDiagramKind(raw));
        return {
          type: "html",
          value: [
            `<figure class="mermaid-diagram" data-pagefind-ignore>`,
            `<div class="mermaid-toolbar">`,
            `<span class="mermaid-label">${label}</span>`,
            `<div class="mermaid-actions">`,
            `<button type="button" class="mermaid-btn" data-mermaid-zoom>放大</button>`,
            `<button type="button" class="mermaid-btn" data-mermaid-toggle>源码</button>`,
            `<button type="button" class="mermaid-btn" data-mermaid-copy>复制</button>`,
            `</div>`,
            `</div>`,
            `<div class="mermaid-canvas" role="img" aria-label="${label}"><span class="mermaid-loading">正在渲染流程图…</span></div>`,
            `<pre class="mermaid-source" hidden><code>${escaped}</code></pre>`,
            `</figure>`,
          ].join(""),
        };
      }
      transform(child);
      return child;
    });
  };

  transform(tree);
};
