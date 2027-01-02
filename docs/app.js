const mockBtn = document.getElementById("mockToggleBtn");
const mockHero = document.getElementById("mockHero");
const mockHeroIcon = document.getElementById("mockHeroIcon");
const mockStatusText = document.getElementById("mockStatusText");
const mockHeroSub = document.getElementById("mockHeroSub");
const mockSteps = document.getElementById("mockSteps");
const mockToggleIc = document.getElementById("mockToggleIc");
const mockToggleLabel = document.getElementById("mockToggleLabel");
const mockMcpRowLabel = document.getElementById("mockMcpRowLabel");
const mockToast = document.getElementById("mockToast");
const mockUpstreamSwitch = document.getElementById("mockUpstreamSwitch");
const mockUpstreamSub = document.getElementById("mockUpstreamSub");
const headerEl = document.querySelector("header");
const stageFrame = document.querySelector(".stage-frame");
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let running = true;
let mockToastTimer = null;

function showMockToast(text) {
  if (!mockToast) return;
  mockToast.textContent = text;
  mockToast.hidden = false;
  clearTimeout(mockToastTimer);
  mockToastTimer = setTimeout(() => {
    mockToast.hidden = true;
  }, 2600);
}

function syncMockPopoverUI() {
  if (mockUpstreamSwitch && mockUpstreamSub) {
    mockUpstreamSwitch.disabled = running;
    mockUpstreamSwitch.parentElement.style.display = running ? "none" : "";
    mockUpstreamSub.textContent = mockUpstreamSwitch.checked
      ? (running ? "已串联本机代理 · 127.0.0.1:6152" : "自动检测系统代理和网络变化")
      : "强制直连 · 不自动接管";
  }
  mockHero?.classList.toggle("idle", !running);
  if (mockHeroIcon) mockHeroIcon.textContent = running ? "✓" : "⏸";
  if (mockStatusText) mockStatusText.textContent = running ? "已检测到中文界面" : "未启动 · 待机中";
  if (mockHeroSub) {
    const up = mockUpstreamSwitch?.checked ? " · 已串联上游" : "";
    mockHeroSub.textContent = running
      ? `127.0.0.1:8080${up} · 智能加速`
      : "点击下方「开启汉化服务」即可使用";
  }
  if (mockToggleIc) mockToggleIc.textContent = running ? "⏹" : "▶";
  if (mockToggleLabel) mockToggleLabel.textContent = running ? "停止汉化服务" : "开启汉化服务";
  if (mockMcpRowLabel) mockMcpRowLabel.textContent = running ? "AI MCP · 已连接 Figma" : "AI MCP 配置与桥接…";
  if (mockSteps) {
    const steps = mockSteps.querySelectorAll(".pop-v4-step");
    const lines = mockSteps.querySelectorAll(".pop-v4-line");
    steps.forEach((el, idx) => el.classList.toggle("is-on", idx === 0 || running));
    lines.forEach((el) => el.classList.toggle("is-on", running));
  }
}

syncMockPopoverUI();

mockBtn?.addEventListener("click", () => {
  running = !running;
  syncMockPopoverUI();
  showMockToast(running ? "演示 · 已在设计文件中识别到中文控件" : "演示 · 已停止服务，可调整智能网络适配");
});

mockUpstreamSwitch?.addEventListener("change", () => {
  syncMockPopoverUI();
  showMockToast(mockUpstreamSwitch.checked ? "演示 · 将自动适配系统网络" : "演示 · 已选择强制直连");
});

document.querySelectorAll(".pop-v4-demo-act").forEach((btn) => {
  btn.addEventListener("click", () => {
    const msg = btn.getAttribute("data-msg");
    if (msg) showMockToast("✓ " + msg);
  });
});

// KV 渐变色流动极光背景（纯流光渐变，无粒子/无圆点）
const kvCanvas = document.getElementById("kvParticles");
if (kvCanvas && !prefersReducedMotion) {
  const ctx = kvCanvas.getContext("2d");
  const heroSection = kvCanvas.closest(".hero-center");
  let width = 0;
  let height = 0;
  let isMobile = window.innerWidth <= 768;
  let dpr = isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  let pointer = { x: 0.5, y: 0.5, targetX: 0.5, targetY: 0.5 };
  let time = 0;
  let rafId = 0;
  let lastFrame = 0;
  let heroInView = true;

  function initFlowCanvas() {
    const rect = kvCanvas.getBoundingClientRect();
    width = Math.max(rect.width, 320);
    height = Math.max(rect.height, 420);
    isMobile = window.innerWidth <= 768;
    dpr = isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    kvCanvas.width = Math.floor(width * dpr);
    kvCanvas.height = Math.floor(height * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawFlowBlob(cx, cy, rx, ry, angle, stops) {
    if (!ctx) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.scale(1, ry / rx);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    stops.forEach(([offset, color]) => grad.addColorStop(offset, color));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function renderFlowGradient(now) {
    if (!ctx) return;
    if (document.hidden || !heroInView) return;
    if (isMobile && now - lastFrame < 33) {
      rafId = window.requestAnimationFrame(renderFlowGradient);
      return;
    }
    lastFrame = now || 0;
    time += isMobile ? 0.015 : 0.0085;
    pointer.x += (pointer.targetX - pointer.x) * 0.045;
    pointer.y += (pointer.targetY - pointer.y) * 0.045;

    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";

    const mx = (pointer.x - 0.5) * 70;
    const my = (pointer.y - 0.5) * 36;

    // 1. 流动电光蓝-青色光团
    drawFlowBlob(
      width * (0.34 + Math.sin(time * 0.9) * 0.14) + mx * 0.6,
      height * (0.58 + Math.cos(time * 0.7) * 0.1) + my * 0.5,
      width * 0.34,
      height * 0.28,
      Math.sin(time * 0.4) * 0.3,
      [
        [0, "rgba(56, 189, 248, 0.34)"],
        [0.45, "rgba(59, 130, 246, 0.20)"],
        [1, "rgba(0, 0, 0, 0)"],
      ]
    );

    // 2. 流动深紫-亮紫核心光弧
    drawFlowBlob(
      width * (0.52 + Math.cos(time * 0.75) * 0.15) + mx * 0.8,
      height * (0.64 + Math.sin(time * 0.85) * 0.09) + my * 0.6,
      width * 0.38,
      height * 0.26,
      Math.cos(time * 0.35) * 0.25,
      [
        [0, "rgba(216, 180, 254, 0.36)"],
        [0.4, "rgba(139, 92, 246, 0.26)"],
        [0.75, "rgba(109, 40, 217, 0.10)"],
        [1, "rgba(0, 0, 0, 0)"],
      ]
    );

    // 3. 流动粉紫-洋红光带
    drawFlowBlob(
      width * (0.66 + Math.sin(time * 0.65 + 2.1) * 0.14) - mx * 0.5,
      height * (0.56 + Math.cos(time * 0.9 + 1.2) * 0.11) - my * 0.4,
      width * 0.31,
      height * 0.25,
      -Math.sin(time * 0.45) * 0.3,
      [
        [0, "rgba(232, 121, 249, 0.28)"],
        [0.48, "rgba(168, 85, 247, 0.18)"],
        [1, "rgba(0, 0, 0, 0)"],
      ]
    );

    // 4. 跟随鼠标的柔和流光高光
    drawFlowBlob(
      width * pointer.x,
      height * pointer.y,
      width * 0.22,
      height * 0.20,
      0,
      [
        [0, "rgba(196, 181, 253, 0.14)"],
        [0.55, "rgba(96, 165, 250, 0.07)"],
        [1, "rgba(0, 0, 0, 0)"],
      ]
    );

    ctx.globalCompositeOperation = "source-over";

    if (!document.hidden && heroInView) {
      rafId = window.requestAnimationFrame(renderFlowGradient);
    }
  }

  function startFlow() {
    if (document.hidden || !heroInView) return;
    window.cancelAnimationFrame(rafId);
    rafId = window.requestAnimationFrame(renderFlowGradient);
  }

  heroSection?.addEventListener("mousemove", (e) => {
    const rect = kvCanvas.getBoundingClientRect();
    pointer.targetX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    pointer.targetY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  });

  heroSection?.addEventListener("mouseleave", () => {
    pointer.targetX = 0.5;
    pointer.targetY = 0.5;
  });

  window.addEventListener("resize", initFlowCanvas);
  document.addEventListener("visibilitychange", startFlow);

  if (heroSection && "IntersectionObserver" in window) {
    new IntersectionObserver(
      (entries) => {
        heroInView = entries[0]?.isIntersecting ?? true;
        if (heroInView) startFlow();
        else window.cancelAnimationFrame(rafId);
      },
      { threshold: 0 }
    ).observe(heroSection);
  }

  const bootCanvas = () => {
    initFlowCanvas();
    startFlow();
  };
  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(bootCanvas, { timeout: 350 });
  } else {
    window.setTimeout(bootCanvas, 200);
  }
}

// Bento 卡片鼠标聚光灯追踪
document.querySelectorAll(".bento-card").forEach((card) => {
  card.addEventListener("mousemove", (e) => {
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    card.style.setProperty("--my", `${e.clientY - rect.top}px`);
  });
});

// 滚动渐入动画（IntersectionObserver）
const revealTargets = document.querySelectorAll(
  ".section-intro, .bento-card, .step-col, .faq-clean details"
);

if (!prefersReducedMotion && "IntersectionObserver" in window) {
  revealTargets.forEach((el) => {
    el.classList.add("reveal-ready");
    const siblings = el.parentElement ? Array.from(el.parentElement.children) : [];
    const localIndex = Math.max(0, siblings.indexOf(el));
    el.style.transitionDelay = `${Math.min(localIndex * 70, 240)}ms`;
  });

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
  );

  revealTargets.forEach((el) => observer.observe(el));
}

// 顶部阅读进度条
let ticking = false;

function updateScrollEffects() {
  const scrollTop = window.scrollY || document.documentElement.scrollTop;
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
  const progress = maxScroll > 0 ? Math.min(100, (scrollTop / maxScroll) * 100) : 0;

  document.documentElement.style.setProperty("--scroll-progress", `${progress.toFixed(2)}%`);
  headerEl?.classList.toggle("scrolled", scrollTop > 20);

  ticking = false;
}

window.addEventListener(
  "scroll",
  () => {
    if (!ticking) {
      window.requestAnimationFrame(updateScrollEffects);
      ticking = true;
    }
  },
  { passive: true }
);

if (stageFrame) {
  function setSplit(percent) {
    const value = Math.max(0, Math.min(100, percent));
    stageFrame.style.setProperty("--split", value + "%");
    stageFrame.setAttribute("aria-valuenow", Math.round(value));
  }

  function followPointer(event) {
    if (!event.isPrimary) return;
    const rect = stageFrame.getBoundingClientRect();
    setSplit(100 * (event.clientX - rect.left) / rect.width);
  }

  stageFrame.addEventListener("pointermove", followPointer);
  stageFrame.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    stageFrame.setPointerCapture(event.pointerId);
    followPointer(event);
  });
  stageFrame.addEventListener("pointerleave", event => {
    if (event.pointerType === "mouse") setSplit(50);
  });
  stageFrame.addEventListener("keydown", event => {
    const current = Number(stageFrame.getAttribute("aria-valuenow"));
    switch (event.key) {
      case "ArrowLeft": case "ArrowDown": setSplit(current - 5); break;
      case "ArrowRight": case "ArrowUp": setSplit(current + 5); break;
      case "Home": setSplit(0); break;
      case "End": setSplit(100); break;
      default: return;
    }
    event.preventDefault();
  });
}

updateScrollEffects();

// Intel 安装包独立发布，确认后才记录下载。
const intelModal = document.getElementById("intelModal");
const intelConfirm = document.getElementById("intelConfirm");
if (intelModal?.showModal) {
  document.getElementById("intelDownloadBtn")?.addEventListener("click", (event) => {
    event.preventDefault();
    intelModal.showModal();
  });
  document.getElementById("intelClose").addEventListener("click", () => intelModal.close());
  intelConfirm.addEventListener("click", () => intelModal.close());
  if (location.hash === "#intelDownloadBtn") intelModal.showModal();
}

// Windows 版下载提示弹窗
const winDownloadBtn = document.getElementById("winDownloadBtn");
const winModal = document.getElementById("winModal");
const winModalClose = document.getElementById("winModalClose");
const winModalConfirm = document.getElementById("winModalConfirm");

function openWinModal() {
  if (!winModal) return;
  winModal.hidden = false;
  requestAnimationFrame(() => winModal.classList.add("open"));
}

function closeWinModal() {
  if (!winModal) return;
  winModal.classList.remove("open");
  setTimeout(() => {
    if (!winModal.classList.contains("open")) {
      winModal.hidden = true;
    }
  }, 240);
}

winDownloadBtn?.addEventListener("click", (e) => {
  e.preventDefault();
  openWinModal();
});

winModalClose?.addEventListener("click", closeWinModal);
winModalConfirm?.addEventListener("click", closeWinModal);

winModal?.addEventListener("click", (e) => {
  if (e.target === winModal) closeWinModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && winModal && !winModal.hidden) {
    closeWinModal();
  }
});

// GitHub Releases 累计下载总数实时统计
(function initDownloadCounter() {
  const metricEl = document.getElementById("downloadMetric");
  const countEl = document.getElementById("totalDownloads");
  if (!metricEl || !countEl) return;

  const REPO_API = "https://api.github.com/repos/kailous/FigCN/releases?per_page=100";
  const CACHE_KEY = "figcn_dl_stats_v1";
  const CACHE_TTL_MS = 2 * 60 * 1000;
  let currentDisplayed = 0;

  function formatNumber(n) {
    return Number(n).toLocaleString("zh-CN");
  }

  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.count === "number" && parsed.count >= 0) {
        return parsed;
      }
    } catch {}
    return null;
  }

  function writeCache(count) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ count, ts: Date.now() }));
    } catch {}
  }

  function renderCount(target, animate) {
    metricEl.hidden = false;
    if (!animate || prefersReducedMotion || target === currentDisplayed) {
      currentDisplayed = target;
      countEl.textContent = formatNumber(target);
      return;
    }

    const start = currentDisplayed;
    const diff = target - start;
    const duration = 680;
    const startTime = performance.now();

    function step(now) {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const value = Math.round(start + diff * eased);
      countEl.textContent = formatNumber(value);
      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        currentDisplayed = target;
      }
    }
    requestAnimationFrame(step);
  }

  async function fetchTotalDownloads() {
    try {
      const res = await fetch(REPO_API, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!res.ok) return;
      const releases = await res.json();
      if (!Array.isArray(releases)) return;

      let total = 0;
      for (const rel of releases) {
        if (!Array.isArray(rel.assets)) continue;
        for (const asset of rel.assets) {
          total += Number(asset.download_count) || 0;
        }
      }

      writeCache(total);
      renderCount(total, true);
    } catch {
      // 网络受限或触发速率限制时静默保留缓存值或保持隐藏
    }
  }

  const cached = readCache();
  if (cached) {
    renderCount(cached.count, false);
  }
  if (!cached || Date.now() - cached.ts > CACHE_TTL_MS) {
    let dlFetched = false;
    const triggerFetch = () => {
      if (dlFetched) return;
      dlFetched = true;
      fetchTotalDownloads();
    };
    ["pointerdown", "mousemove", "scroll", "keydown", "touchstart"].forEach((evt) => {
      window.addEventListener(evt, triggerFetch, { once: true, passive: true });
    });
  }

  // 用户点击下载时立即 +1 反馈
  function bumpOnDownload() {
    if (metricEl.hidden) return;
    const next = currentDisplayed + 1;
    writeCache(next);
    renderCount(next, false);
  }

  document.getElementById("macDownloadBtn")?.addEventListener("click", bumpOnDownload);
  intelConfirm?.addEventListener("click", bumpOnDownload);
  winModalConfirm?.addEventListener("click", bumpOnDownload);
})();

// FAQ 命令一键复制
document.querySelectorAll(".cmd-copy-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const text = btn.getAttribute("data-copy") || "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const original = btn.textContent;
      btn.textContent = "已复制 ✓";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = original;
        btn.classList.remove("copied");
      }, 2000);
    } catch {
      btn.textContent = "请手动复制";
    }
  });
});

// GitHub 实时 Star 数 + 下载后引导 Star Toast
(function initGitHubStarFeatures() {
  const starCountEl = document.getElementById("starCount");
  const starToast = document.getElementById("starToast");
  const starToastClose = document.getElementById("starToastClose");
  const starToastCta = document.getElementById("starToastCta");

  // 1. Live Star Count with localStorage cache
  if (starCountEl) {
    const STAR_CACHE_KEY = "figcn_star_stats_v1";
    const STAR_TTL_MS = 5 * 60 * 1000;

    function renderStar(n) {
      starCountEl.textContent = Number(n).toLocaleString("zh-CN");
      starCountEl.hidden = false;
    }

    let cached = null;
    try {
      const raw = localStorage.getItem(STAR_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.stars === "number" && parsed.stars >= 0) {
          cached = parsed;
          renderStar(parsed.stars);
        }
      }
    } catch {}

    if (!cached) {
      renderStar(13);
    }

    if (!cached || Date.now() - cached.ts > STAR_TTL_MS) {
      let fetched = false;
      const fetchStars = () => {
        if (fetched) return;
        fetched = true;
        fetch("https://api.github.com/repos/kailous/FigCN", {
          headers: { Accept: "application/vnd.github+json" },
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((repo) => {
            if (repo && typeof repo.stargazers_count === "number") {
              try {
                localStorage.setItem(
                  STAR_CACHE_KEY,
                  JSON.stringify({ stars: repo.stargazers_count, ts: Date.now() })
                );
              } catch {}
              renderStar(repo.stargazers_count);
            }
          })
          .catch(() => {});
      };
      ["pointerdown", "mousemove", "scroll", "keydown", "touchstart"].forEach((evt) => {
        window.addEventListener(evt, fetchStars, { once: true, passive: true });
      });
    }
  }

  // 2. Post-Download Star Toast
  if (!starToast) return;
  let hideTimer = 0;

  function hideStarToast() {
    window.clearTimeout(hideTimer);
    starToast.classList.remove("open");
    setTimeout(() => {
      if (!starToast.classList.contains("open")) {
        starToast.hidden = true;
      }
    }, 280);
  }

  function showStarToast() {
    window.clearTimeout(hideTimer);
    starToast.hidden = false;
    requestAnimationFrame(() => starToast.classList.add("open"));
    hideTimer = window.setTimeout(hideStarToast, 8000);
  }

  starToast.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
  starToast.addEventListener("mouseleave", () => {
    hideTimer = window.setTimeout(hideStarToast, 4000);
  });
  starToastClose?.addEventListener("click", hideStarToast);
  starToastCta?.addEventListener("click", hideStarToast);

  document.getElementById("macDownloadBtn")?.addEventListener("click", showStarToast);
  intelConfirm?.addEventListener("click", showStarToast);
  document.getElementById("winModalConfirm")?.addEventListener("click", showStarToast);
})();

// 用户真实评价与星级反馈（懒加载，不影响首屏 PageSpeed）
(function initUserFeedback() {
  const section = document.getElementById("feedback");
  const form = document.getElementById("fbForm");
  const listEl = document.getElementById("fbList");
  const summaryEl = document.getElementById("fbSummary");
  const avgEl = document.getElementById("fbAvg");
  const countEl = document.getElementById("fbCount");
  const msgEl = document.getElementById("fbMsg");
  const submitBtn = document.getElementById("fbSubmit");
  const starHintEl = document.getElementById("fbStarHint");
  const starBtns = Array.from(document.querySelectorAll("#fbStars .fb-star"));
  const platBtns = Array.from(document.querySelectorAll("#fbPlatforms .fb-plat"));

  if (!section || !form || !listEl) return;

  const hints = ["", "1 分 · 体验不好", "2 分 · 有待改进", "3 分 · 还可以", "4 分 · 很好用", "5 分 · 非常推荐"];
  let selectedRating = 5;
  let selectedPlatform = "macOS";
  let loaded = false;

  function renderStarsUI(val) {
    starBtns.forEach((btn) => {
      const v = Number(btn.getAttribute("data-val"));
      btn.classList.toggle("active", v <= val);
    });
    if (starHintEl) starHintEl.textContent = hints[val] || "";
  }

  starBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedRating = Number(btn.getAttribute("data-val")) || 5;
      renderStarsUI(selectedRating);
    });
  });

  platBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPlatform = btn.getAttribute("data-plat") || "macOS";
      platBtns.forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  function formatDate(iso) {
    try {
      const d = new Date(iso);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    } catch {
      return "";
    }
  }

  function createCard(item) {
    const card = document.createElement("article");
    card.className = "fb-card";

    const head = document.createElement("div");
    head.className = "fb-card-head";

    const user = document.createElement("div");
    user.className = "fb-card-user";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = item.nickname || "匿名设计师";
    const platSpan = document.createElement("span");
    platSpan.className = "fb-card-plat";
    platSpan.textContent = item.platform || "macOS";
    user.append(nameSpan, platSpan);

    const stars = document.createElement("div");
    stars.className = "fb-card-stars";
    const r = Math.max(1, Math.min(5, Number(item.rating) || 5));
    stars.textContent = "★".repeat(r) + "☆".repeat(5 - r);
    stars.setAttribute("aria-label", `${r} 星`);

    head.append(user, stars);

    const text = document.createElement("p");
    text.className = "fb-card-text";
    text.textContent = item.content || "";

    const date = document.createElement("div");
    date.className = "fb-card-date";
    date.textContent = formatDate(item.created_at);

    card.append(head, text, date);
    return card;
  }

  function updateSummary(count, avg) {
    if (!summaryEl || !avgEl || !countEl) return;
    if (count > 0) {
      avgEl.textContent = Number(avg).toFixed(1);
      countEl.textContent = String(count);
      summaryEl.hidden = false;
    } else {
      summaryEl.hidden = true;
    }
  }

  function renderList(items) {
    listEl.innerHTML = "";
    if (!Array.isArray(items) || items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "fb-empty";
      empty.textContent = "还没有人留言，欢迎成为第一位分享真实体验的用户 ✨";
      listEl.appendChild(empty);
      return;
    }
    items.forEach((item) => listEl.appendChild(createCard(item)));
  }

  async function loadFeedback() {
    if (loaded) return;
    loaded = true;
    try {
      const res = await fetch("/api/feedback", { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("fetch failed");
      const data = await res.json();
      updateSummary(data.count || 0, data.avgRating || 0);
      renderList(data.items || []);
    } catch {
      renderList([]);
    }
  }

  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          io.disconnect();
          loadFeedback();
        }
      },
      { rootMargin: "300px 0px" }
    );
    io.observe(section);
  } else {
    loadFeedback();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nickname = document.getElementById("fbNickname")?.value.trim() || "";
    const content = document.getElementById("fbContent")?.value.trim() || "";
    const website = document.getElementById("fbWebsite")?.value || "";

    if (content.length < 2) {
      if (msgEl) {
        msgEl.textContent = "请至少输入 2 个字的真实评价或建议";
        msgEl.className = "fb-msg err";
      }
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    if (msgEl) {
      msgEl.textContent = "正在提交…";
      msgEl.className = "fb-msg";
    }

    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nickname,
          platform: selectedPlatform,
          rating: selectedRating,
          content,
          website,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "提交失败，请稍后再试");
      }

      if (msgEl) {
        msgEl.textContent = "感谢你的真实反馈！评价已发布 ✓";
        msgEl.className = "fb-msg ok";
      }
      form.reset();
      selectedRating = 5;
      renderStarsUI(5);

      if (data.item) {
        const emptyEl = listEl.querySelector(".fb-empty");
        if (emptyEl) emptyEl.remove();
        listEl.prepend(createCard(data.item));
        updateSummary(data.count || 1, data.avgRating || 5);
      } else {
        loaded = false;
        loadFeedback();
      }
    } catch (err) {
      if (msgEl) {
        msgEl.textContent = err?.message || "提交失败，请稍后再试";
        msgEl.className = "fb-msg err";
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
})();


// 新版本云端构建状态实时检测（构建中拦截 404 下载并展示实时构建进度）
(function initReleaseBuildGuard() {
  const card = document.getElementById("buildStatusCard");
  const titleEl = document.getElementById("buildStatusTitle");
  const pctEl = document.getElementById("buildStatusPct");
  const fillEl = document.getElementById("buildProgressFill");
  const stageEl = document.getElementById("buildStatusStage");
  const jobsEl = document.getElementById("buildJobs");
  const runLinkEl = document.getElementById("buildRunLink");
  const fallbackEl = document.getElementById("buildFallback");
  const macBtn = document.getElementById("macDownloadBtn");
  const winBtn = document.getElementById("winDownloadBtn");
  const winConfirmBtn = document.getElementById("winModalConfirm");
  const intelBtn = document.getElementById("intelDownloadBtn");
  const intelConfirmBtn = document.getElementById("intelConfirm");

  if (!card || !macBtn) return;

  const badgeText = document.querySelector("[data-ver-badge]")?.textContent?.trim() || "";
  const targetVersion = badgeText.replace(/^v/i, "");
  if (!targetVersion) return;

  let isReady = true;
  let wasBuilding = false;
  let lastProgress = 0;
  let pollTimer = null;

  function pulseCard(customMsg) {
    card.hidden = false;
    if (customMsg && stageEl) {
      stageEl.textContent = customMsg;
    }
    card.classList.remove("pulse");
    void card.offsetWidth;
    card.classList.add("pulse");
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => card.classList.remove("pulse"), 1400);
  }

  function renderBuildingState(data) {
    isReady = false;
    wasBuilding = true;
    lastProgress = Number(data.progress) || 12;

    card.hidden = false;
    card.classList.remove("ready");
    if (titleEl) {
      titleEl.textContent = data.failed
        ? `新版本 v${targetVersion} 构建异常`
        : `新版本 v${targetVersion} 正在云端构建中，请稍等…`;
    }
    if (pctEl) pctEl.textContent = `${lastProgress}%`;
    if (fillEl) fillEl.style.width = `${lastProgress}%`;
    if (stageEl) stageEl.textContent = data.stage || "正在云端编译打包，完成后将自动开放下载";
    if (runLinkEl && data.runUrl) runLinkEl.href = data.runUrl;

    if (jobsEl) {
      jobsEl.innerHTML = "";
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      for (const job of jobs) {
        const pill = document.createElement("span");
        const isFailed = job.status === "completed" && job.conclusion && job.conclusion !== "success";
        const cls = isFailed ? "failed" : job.status === "completed" ? "completed" : job.status === "in_progress" ? "in_progress" : "queued";
        pill.className = `build-job-pill ${cls}`;
        const icon = isFailed ? "✕" : job.status === "completed" ? "✓" : job.status === "in_progress" ? "⟳" : "○";
        const suffix = job.status === "in_progress" ? ` ${job.percent}%` : "";
        pill.textContent = `${icon} ${job.label}${suffix}`;
        jobsEl.appendChild(pill);
      }
    }

    if (fallbackEl) {
      if (data.fallback && data.fallback.version) {
        const links = [];
        if (data.fallback.macUrl) {
          links.push(`<a href="${data.fallback.macUrl}" download>Mac · Apple Silicon</a>`);
        }
        if (data.fallback.intelUrl) {
          links.push(`<a href="${data.fallback.intelUrl}" download>Mac · Intel</a>`);
        }
        if (data.fallback.winUrl) {
          links.push(`<a href="${data.fallback.winUrl}" download>Windows</a>`);
        }
        if (links.length > 0) {
          fallbackEl.innerHTML = `急用可先下 v${data.fallback.version}：${links.join(" / ")}`;
          fallbackEl.hidden = false;
        } else {
          fallbackEl.hidden = true;
        }
      } else {
        fallbackEl.hidden = true;
      }
    }

    macBtn.classList.add("is-building");
    winBtn?.classList.add("is-building");
    intelBtn?.classList.add("is-building");
  }

  function renderReadyState(data) {
    isReady = true;
    macBtn.classList.remove("is-building");
    winBtn?.classList.remove("is-building");
    intelBtn?.classList.remove("is-building");
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }

    if (wasBuilding) {
      card.hidden = false;
      card.classList.add("ready");
      if (titleEl) titleEl.textContent = `FigCN v${targetVersion} 已构建完成，现在可以下载了！`;
      if (pctEl) pctEl.textContent = "100%";
      if (fillEl) fillEl.style.width = "100%";
      if (stageEl) stageEl.textContent = "macOS 与 Windows 安装包均已就绪，点击上方按钮即可下载。";
      if (jobsEl) jobsEl.innerHTML = "";
      if (fallbackEl) fallbackEl.hidden = true;
      if (runLinkEl && data.runUrl) {
        runLinkEl.href = data.runUrl;
        runLinkEl.textContent = "查看 Release 发布页 →";
      }
    } else {
      card.hidden = true;
    }
  }

  let failures = 0;
  async function checkStatus() {
    try {
      const res = await fetch(`/api/release-status?version=${encodeURIComponent(targetVersion)}`, {
        cache: "no-store", signal: AbortSignal.timeout(22000),
      });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (data.version !== targetVersion) throw Error();
      if (data.ready) {
        renderReadyState(data);
        return;
      }
      if (data.building === true && !data.failed) {
        failures = 0;
        renderBuildingState(data);
        pollTimer = setTimeout(checkStatus, 12000);
        return;
      }
      if (data.failed) {
        renderBuildingState({ ...data, stage: "构建失败，请查看发布页或使用上一稳定版。" });
      } else {
        card.hidden = true;
      }
    } catch {
      card.hidden = true;
    }
    // Unknown status must not leave the direct links disabled.
    isReady = true;
    macBtn.classList.remove("is-building");
    winBtn?.classList.remove("is-building");
    intelBtn?.classList.remove("is-building");
    if (++failures <= 5) {
      pollTimer = setTimeout(checkStatus, Math.min(60000, 12000 * 2 ** (failures - 1)));
    }
  }

  function guardDownloadClick(e) {
    if (isReady) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    pulseCard(`新版本 v${targetVersion} 正在云端构建中（当前 ${lastProgress}%），预计 1~3 分钟完成，请稍候…`);
  }

  macBtn.addEventListener("click", guardDownloadClick, { capture: true });
  winBtn?.addEventListener("click", guardDownloadClick, { capture: true });
  winConfirmBtn?.addEventListener("click", guardDownloadClick, { capture: true });
  intelBtn?.addEventListener("click", guardDownloadClick, { capture: true });
  intelConfirmBtn?.addEventListener("click", guardDownloadClick, { capture: true });

  checkStatus();
})();

// 微信交流群二维码弹窗
(() => {
  const modal = document.getElementById("wechatModal");
  const closeBtn = document.getElementById("wechatModalClose");
  if (!modal) return;

  function openWechatModal(e) {
    if (e) e.preventDefault();
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add("open"));
  }

  function closeWechatModal() {
    modal.classList.remove("open");
    setTimeout(() => {
      if (!modal.classList.contains("open")) modal.hidden = true;
    }, 200);
  }

  document.querySelectorAll("[data-open-wechat]").forEach((el) => {
    el.addEventListener("click", openWechatModal);
  });
  closeBtn?.addEventListener("click", closeWechatModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeWechatModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) closeWechatModal();
  });
})();

// 轻量无 Cookie 官网事件与来源统计（不依赖 URL 参数，自动通过 referrer 归类）
(() => {
  if (location.hostname === "127.0.0.1" || location.hostname === "localhost") return;

  function sendTrack(event, extra) {
    const payload = JSON.stringify(Object.assign({ event }, extra || {}));
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([payload], { type: "application/json" });
        navigator.sendBeacon("/api/track", blob);
        return;
      }
    } catch {}
    fetch("/api/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }

  try {
    if (!sessionStorage.getItem("figcn_pv_sent")) {
      sessionStorage.setItem("figcn_pv_sent", "1");
      sendTrack("pv", { referrer: document.referrer || "" });
    }
  } catch {
    sendTrack("pv", { referrer: document.referrer || "" });
  }

  document.getElementById("macDownloadBtn")?.addEventListener("click", () => sendTrack("dl_mac"));
  intelConfirm?.addEventListener("click", () => sendTrack("dl_mac"));
  document.getElementById("winModalConfirm")?.addEventListener("click", () => sendTrack("dl_win"));
  document.querySelectorAll("[data-open-wechat]").forEach((el) => {
    el.addEventListener("click", () => sendTrack("open_wechat"));
  });
  document.getElementById("navStarBtn")?.addEventListener("click", () => sendTrack("click_star"));
  document.getElementById("starToastCta")?.addEventListener("click", () => sendTrack("click_star"));
  document.querySelectorAll('a[href*="community.html"]').forEach((el) => {
    el.addEventListener("click", () => sendTrack("click_community"));
  });
})();

// 官网本地演示，不访问 MCP 服务。
const bridgeDemo = document.querySelector("#bridge-demo");
if (bridgeDemo) {
  const panel = bridgeDemo.querySelector(".bridge-panel");
  const action = bridgeDemo.querySelector(".bridge-action");
  const rail = bridgeDemo.querySelector(".bridge-rail button");
  const minimize = bridgeDemo.querySelector(".bridge-head button");
  const lock = bridgeDemo.querySelector(".bridge-lock");

  function togglePanel() {
    const tucked = !panel.hidden;
    panel.hidden = tucked;
    bridgeDemo.querySelector(".bridge-design").hidden = !tucked;
    bridgeDemo.querySelector(".bridge-live").hidden = !tucked;
    action.textContent = tucked ? "展开 FigCN Bridge" : "试试收起 Bridge";
    rail.setAttribute("aria-expanded", String(!tucked));
  }
  action.addEventListener("click", togglePanel);
  rail.addEventListener("click", togglePanel);
  minimize.addEventListener("click", () => {
    togglePanel();
    rail.focus({ preventScroll: true });
  });
  lock.addEventListener("click", () => {
    lock.setAttribute("aria-checked", String(lock.getAttribute("aria-checked") !== "true"));
  });
}

const scenes = document.querySelector("#shortcuts");
if (scenes) {
  const sample = scenes.querySelector(".scene-selection");
  const styles = [["fontWeight", "700"], ["fontStyle", "italic"], ["textDecoration", "underline"]];
  scenes.querySelectorAll(".scene-tools button").forEach((button, i) => {
    button.onclick = () => {
      const active = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(active));
      const [key, value] = styles[i];
      sample.style[key] = active ? value : "";
    };
  });

  const fonts = { 思源: ["思源黑体", "思源宋体"], 苹方: ["苹方-简", "苹方-繁"], heiti: ["华文黑体", "黑体-简"] };
  const keywords = { 斜切: "斜切 · Skew", 图标库: "图标库 · Iconify", 样机: "mockup" };
  scenes.querySelectorAll(".scene-picks button").forEach(button => {
    button.onclick = () => {
      const card = button.closest(".scene-art");
      const query = button.textContent;
      card.querySelector(".scene-query").textContent = query;
      card.querySelectorAll("button").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
      const plugin = card.querySelector(".plugin-match");
      if (plugin) {
        plugin.dataset.kind = query;
        plugin.querySelector("strong").textContent = keywords[query];
      } else {
        card.querySelectorAll(".font-match span").forEach((item, i) => {
          item.textContent = fonts[query][i];
          item.classList.toggle("song", item.textContent.includes("宋体"));
        });
      }
    };
  });
}

// 三个演示共享同一网格，切换时保留各自的交互状态。
const featureTabs = document.querySelector(".feature-tabs");
if (featureTabs) {
  const track = document.querySelector(".feature-panels");
  const tabs = [...featureTabs.querySelectorAll("button")];
  const slides = tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));
  const fromHash = () => slides.findIndex(slide => location.hash === "#" + slide.id);
  let active = 0;

  function selectSlide(index, focus = false) {
    active = (index + slides.length) % slides.length;
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === active));
      tab.tabIndex = i === active ? 0 : -1;
      slides[i].inert = i !== active;
      slides[i].style.setProperty("--offset", (i - active) * 100 + "%");
    });
    if (focus) tabs[active].focus({ preventScroll: true });
  }

  tabs.forEach((tab, i) => {
    slides[i].setAttribute("role", "tabpanel");
    slides[i].setAttribute("aria-labelledby", tab.id);
    tab.addEventListener("click", () => selectSlide(i));
  });
  featureTabs.addEventListener("keydown", event => {
    const destinations = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: slides.length - 1 };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    selectSlide(destinations[event.key], true);
  });
  let start;
  track.addEventListener("pointerdown", event => {
    start = event.isPrimary && event.pointerType === "touch" &&
      !event.target.closest("button, input, label, a") ? event : null;
  });
  track.addEventListener("pointercancel", () => { start = null; });
  track.addEventListener("pointerup", event => {
    if (!start || event.pointerId !== start.pointerId) return;
    const dx = event.clientX - start.clientX;
    const dy = event.clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5)) {
      selectSlide(active + (dx < 0 ? 1 : -1));
    }
  });
  window.addEventListener("hashchange", () => {
    if (fromHash() >= 0) selectSlide(fromHash());
  });
  featureTabs.hidden = false;
  track.classList.add("is-slider");
  selectSlide(Math.max(0, fromHash()));
  requestAnimationFrame(() => track.classList.add("ready"));
}
