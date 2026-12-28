(() => {
  if (window.__figcnLightboxInit) return;
  window.__figcnLightboxInit = true;

  const SELECTOR = [
    ".doc-figure img",
    "main figure img",
    ".ssr-inline-img img",
    ".ssr-cover img",
    ".inline-img-wrap img",
    ".detail-cover img",
  ].join(",");

  const style = document.createElement("style");
  style.textContent = `
    ${SELECTOR} { cursor: zoom-in; }
    .figcn-lb {
      position: fixed;
      inset: 0;
      z-index: 9999;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 14px;
      padding: 28px 20px;
      background: rgba(6, 8, 12, 0.88);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      opacity: 0;
      visibility: hidden;
      transition: opacity 0.2s ease, visibility 0.2s ease;
      cursor: zoom-out;
    }
    .figcn-lb.open {
      opacity: 1;
      visibility: visible;
    }
    .figcn-lb-img {
      max-width: min(92vw, 1520px);
      max-height: 84vh;
      width: auto;
      height: auto;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 24px 70px rgba(0, 0, 0, 0.65);
      transform: scale(0.96);
      transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
      cursor: zoom-out;
      user-select: none;
    }
    .figcn-lb.open .figcn-lb-img {
      transform: scale(1);
    }
    .figcn-lb-caption {
      max-width: min(88vw, 900px);
      color: #d4d8e2;
      font-size: 13.5px;
      line-height: 1.5;
      text-align: center;
    }
    .figcn-lb-caption:empty { display: none; }
    .figcn-lb-close {
      position: fixed;
      top: 18px;
      right: 22px;
      width: 40px;
      height: 40px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(20, 23, 32, 0.85);
      color: #f4f6fb;
      font-size: 22px;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
    }
    .figcn-lb-close:hover {
      background: rgba(255, 255, 255, 0.16);
      border-color: rgba(255, 255, 255, 0.42);
      transform: scale(1.06);
    }
    .figcn-lb-close:focus-visible {
      outline: 2px solid #90c4ff;
      outline-offset: 2px;
    }
  `;
  document.head.appendChild(style);

  let overlay = null;
  let imgEl = null;
  let capEl = null;
  let closeBtn = null;
  let prevOverflow = "";
  let lastTrigger = null;

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement("div");
    overlay.className = "figcn-lb";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "图片放大预览");

    closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "figcn-lb-close";
    closeBtn.setAttribute("aria-label", "关闭放大预览");
    closeBtn.innerHTML = "&times;";

    imgEl = document.createElement("img");
    imgEl.className = "figcn-lb-img";
    imgEl.alt = "";

    capEl = document.createElement("div");
    capEl.className = "figcn-lb-caption";

    overlay.appendChild(closeBtn);
    overlay.appendChild(imgEl);
    overlay.appendChild(capEl);
    document.body.appendChild(overlay);

    // Click anywhere on overlay, zoomed image, or close button to dismiss
    overlay.addEventListener("click", close);
  }

  function open(src, caption, trigger) {
    ensureOverlay();
    lastTrigger = trigger || null;
    imgEl.src = src;
    imgEl.alt = caption || "";
    capEl.textContent = caption || "";
    prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    requestAnimationFrame(() => {
      overlay.classList.add("open");
      closeBtn.focus({ preventScroll: true });
    });
  }

  function close() {
    if (!overlay || !overlay.classList.contains("open")) return;
    overlay.classList.remove("open");
    document.documentElement.style.overflow = prevOverflow;
    if (lastTrigger && typeof lastTrigger.focus === "function") {
      lastTrigger.focus({ preventScroll: true });
    }
    lastTrigger = null;
  }

  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const img = e.target.closest ? e.target.closest(SELECTOR) : null;
    if (!img) return;
    const link = img.closest("a");
    const src = (link && /\.(?:webp|png|jpe?g|gif|svg)(?:[?#]|$)/i.test(link.getAttribute("href") || ""))
      ? link.href
      : (img.currentSrc || img.src);
    if (!src) return;
    e.preventDefault();
    const fig = img.closest("figure");
    const figcap = fig ? fig.querySelector("figcaption") : null;
    const caption = (figcap && figcap.textContent.trim()) || img.alt || "";
    open(src, caption, link || img);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
})();
