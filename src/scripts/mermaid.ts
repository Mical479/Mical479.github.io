let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let renderSeq = 0;
let activeModal: HTMLElement | null = null;
let themeObserverBound = false;

function getMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid");
  }
  return mermaidPromise;
}

function getCurrentTheme(): "dark" | "light" {
  return document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

function buildThemeVariables(theme: "dark" | "light") {
  if (theme === "dark") {
    return {
      background: "#1A1918",
      primaryColor: "#282623",
      primaryTextColor: "#ECEAE4",
      primaryBorderColor: "#D97757",
      secondaryColor: "#23221F",
      secondaryTextColor: "#ECEAE4",
      secondaryBorderColor: "#5C584F",
      tertiaryColor: "#2E2C28",
      tertiaryTextColor: "#ECEAE4",
      tertiaryBorderColor: "#4A4740",
      lineColor: "#9B968B",
      textColor: "#ECEAE4",
      mainBkg: "#282623",
      nodeBorder: "#D97757",
      clusterBkg: "#22211E",
      clusterBorder: "#45423B",
      titleColor: "#ECEAE4",
      edgeLabelBackground: "#1A1918",
      actorBkg: "#282623",
      actorBorder: "#D97757",
      actorTextColor: "#ECEAE4",
      actorLineColor: "#6E6A61",
      signalColor: "#C8C4BA",
      signalTextColor: "#ECEAE4",
      noteBkgColor: "#2E2A24",
      noteBorderColor: "#D97757",
      noteTextColor: "#ECEAE4",
      fontFamily:
        'var(--font-sans), "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif',
      fontSize: "14px",
    };
  }

  return {
    background: "#FAF9F5",
    primaryColor: "#F4F1EA",
    primaryTextColor: "#191918",
    primaryBorderColor: "#C96442",
    secondaryColor: "#EFECE3",
    secondaryTextColor: "#191918",
    secondaryBorderColor: "#B5AFA3",
    tertiaryColor: "#FAF9F5",
    tertiaryTextColor: "#191918",
    tertiaryBorderColor: "#D5D0C5",
    lineColor: "#746F65",
    textColor: "#191918",
    mainBkg: "#F4F1EA",
    nodeBorder: "#C96442",
    clusterBkg: "#F5F3EC",
    clusterBorder: "#D8D3C8",
    titleColor: "#191918",
    edgeLabelBackground: "#FAF9F5",
    actorBkg: "#F4F1EA",
    actorBorder: "#C96442",
    actorTextColor: "#191918",
    actorLineColor: "#B5AFA3",
    signalColor: "#4A4740",
    signalTextColor: "#191918",
    noteBkgColor: "#FBF3EE",
    noteBorderColor: "#C96442",
    noteTextColor: "#191918",
    fontFamily:
      'var(--font-sans), "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif',
    fontSize: "14px",
  };
}

function closeZoomModal() {
  if (!activeModal) return;
  activeModal.remove();
  activeModal = null;
  document.documentElement.style.overflow = "";
}

function openZoomModal(svgHtml: string, title: string) {
  closeZoomModal();

  let scale = 1;
  const overlay = document.createElement("div");
  overlay.className = "mermaid-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", title || "Mermaid 流程图预览");

  overlay.innerHTML = `
    <div class="mermaid-modal-bar">
      <span class="mermaid-modal-title"></span>
      <div class="mermaid-modal-controls">
        <button type="button" class="mermaid-btn" data-zoom-out>−</button>
        <button type="button" class="mermaid-btn" data-zoom-reset>100%</button>
        <button type="button" class="mermaid-btn" data-zoom-in>+</button>
        <button type="button" class="mermaid-btn" data-zoom-close>关闭</button>
      </div>
    </div>
    <div class="mermaid-modal-stage">
      <div class="mermaid-modal-canvas"></div>
    </div>
  `;

  const titleEl = overlay.querySelector(".mermaid-modal-title");
  if (titleEl) titleEl.textContent = title || "Mermaid 流程图";

  const canvas = overlay.querySelector<HTMLElement>(".mermaid-modal-canvas");
  const resetBtn = overlay.querySelector<HTMLButtonElement>("[data-zoom-reset]");
  if (canvas) {
    canvas.innerHTML = svgHtml;
    const svg = canvas.querySelector("svg");
    if (svg) {
      svg.style.maxWidth = "none";
      svg.style.height = "auto";
    }
  }

  function applyScale() {
    if (canvas) {
      canvas.style.transform = `scale(${scale})`;
    }
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(scale * 100)}%`;
    }
  }

  overlay.querySelector("[data-zoom-in]")?.addEventListener("click", () => {
    scale = Math.min(3, +(scale + 0.25).toFixed(2));
    applyScale();
  });
  overlay.querySelector("[data-zoom-out]")?.addEventListener("click", () => {
    scale = Math.max(0.5, +(scale - 0.25).toFixed(2));
    applyScale();
  });
  resetBtn?.addEventListener("click", () => {
    scale = 1;
    applyScale();
  });
  overlay
    .querySelector("[data-zoom-close]")
    ?.addEventListener("click", closeZoomModal);

  overlay.addEventListener("click", event => {
    if (
      event.target === overlay ||
      (event.target as HTMLElement).classList.contains("mermaid-modal-stage")
    ) {
      closeZoomModal();
    }
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      closeZoomModal();
      document.removeEventListener("keydown", onKeyDown);
    }
  };
  document.addEventListener("keydown", onKeyDown);

  document.body.appendChild(overlay);
  document.documentElement.style.overflow = "hidden";
  activeModal = overlay;
}

function bindDiagramControls(figure: HTMLElement) {
  if (figure.dataset.mermaidBound === "true") return;
  figure.dataset.mermaidBound = "true";

  const sourcePre = figure.querySelector<HTMLElement>(".mermaid-source");
  const canvas = figure.querySelector<HTMLElement>(".mermaid-canvas");
  const toggleBtn = figure.querySelector<HTMLButtonElement>(
    "[data-mermaid-toggle]"
  );
  const copyBtn = figure.querySelector<HTMLButtonElement>(
    "[data-mermaid-copy]"
  );
  const zoomBtn = figure.querySelector<HTMLButtonElement>(
    "[data-mermaid-zoom]"
  );
  const label = figure.querySelector(".mermaid-label")?.textContent ?? "";

  toggleBtn?.addEventListener("click", () => {
    if (!sourcePre) return;
    const isHidden = sourcePre.hasAttribute("hidden");
    if (isHidden) {
      sourcePre.removeAttribute("hidden");
      toggleBtn.textContent = "隐藏源码";
    } else {
      sourcePre.setAttribute("hidden", "");
      toggleBtn.textContent = "源码";
    }
  });

  copyBtn?.addEventListener("click", async () => {
    const code = sourcePre?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(code);
      copyBtn.textContent = "已复制";
      setTimeout(() => {
        copyBtn.textContent = "复制";
      }, 1200);
    } catch {
      copyBtn.textContent = "复制失败";
      setTimeout(() => {
        copyBtn.textContent = "复制";
      }, 1200);
    }
  });

  const openZoom = () => {
    const svg = canvas?.querySelector("svg");
    if (svg) {
      openZoomModal(svg.outerHTML, label);
    }
  };

  zoomBtn?.addEventListener("click", openZoom);
  canvas?.addEventListener("click", event => {
    if ((event.target as HTMLElement).closest("a")) return;
    openZoom();
  });
}

export async function renderMermaidDiagrams(): Promise<void> {
  const figures = Array.from(
    document.querySelectorAll<HTMLElement>(".mermaid-diagram")
  );
  if (figures.length === 0) return;

  const theme = getCurrentTheme();
  const { default: mermaid } = await getMermaid();

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    themeVariables: buildThemeVariables(theme),
    flowchart: {
      curve: "basis",
      padding: 14,
    },
    sequence: {
      diagramMarginX: 20,
      diagramMarginY: 16,
      actorMargin: 44,
      messageMargin: 36,
    },
  });

  for (const figure of figures) {
    bindDiagramControls(figure);
    if (figure.dataset.renderedTheme === theme) continue;

    const source = figure.querySelector(".mermaid-source code")?.textContent;
    const canvas = figure.querySelector<HTMLElement>(".mermaid-canvas");
    if (!source || !canvas) continue;

    const id = `mermaid-svg-${++renderSeq}`;
    try {
      const { svg } = await mermaid.render(id, source.trim());
      canvas.innerHTML = svg;
      figure.dataset.renderedTheme = theme;
      figure.removeAttribute("data-mermaid-error");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Mermaid 语法渲染失败";
      canvas.innerHTML = `<div class="mermaid-error">流程图渲染失败：${message}（可点击右上角「源码」查看原始内容）</div>`;
      figure.setAttribute("data-mermaid-error", "true");
    }
  }
}

function initMermaidLifecycle() {
  void renderMermaidDiagrams();

  if (!themeObserverBound) {
    themeObserverBound = true;
    const observer = new MutationObserver(() => {
      if (document.querySelector(".mermaid-diagram")) {
        void renderMermaidDiagrams();
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    document.addEventListener("astro:page-load", () => {
      closeZoomModal();
      void renderMermaidDiagrams();
    });

    document.addEventListener("astro:before-swap", () => {
      closeZoomModal();
    });
  }
}

initMermaidLifecycle();
