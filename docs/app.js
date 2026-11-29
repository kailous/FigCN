const mockBtn = document.getElementById("mockToggleBtn");
const mockStatus = document.getElementById("mockStatus");
const mockStatusText = document.getElementById("mockStatusText");
const mockLog = document.getElementById("mockLog");
const mockLogBtn = document.getElementById("mockLogBtn");
const headerEl = document.querySelector("header");
const stageFrame = document.querySelector(".stage-frame");
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let running = true;

function appendLog(line) {
  if (!mockLog) return;
  if (!mockLog.classList.contains("open")) {
    mockLog.classList.add("open");
    if (mockLogBtn) mockLogBtn.textContent = "隐藏日志";
  }
  const lines = mockLog.innerHTML
    .split("<br>")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-3);
  lines.push(line);
  mockLog.innerHTML = lines.join("<br />");
  mockLog.scrollTop = mockLog.scrollHeight;
}

mockBtn?.addEventListener("click", () => {
  running = !running;
  mockBtn.textContent = running ? "停止汉化并恢复网络" : "启动汉化助手";
  mockBtn.classList.toggle("idle", !running);
  mockStatus?.classList.toggle("idle", !running);
  if (mockStatusText) {
    mockStatusText.textContent = running ? "运行中" : "未启动";
  }
  appendLog(running ? "[FigCN] 已就绪，正在汉化 Figma" : "[FigCN] 已停止并恢复系统网络");
});

mockLogBtn?.addEventListener("click", () => {
  const open = mockLog?.classList.toggle("open");
  mockLogBtn.textContent = open ? "隐藏日志" : "查看日志";
});

// 模拟卡片辅助按钮交互反馈
const actionLogs = {
  "重装证书": "[FigCN] 本地 CA 证书已检查并信任",
  "更新语言包": "[FigCN] 已拉取最新 zh.json 语言包",
  "清理 Figma 缓存": "[FigCN] Figma 英文缓存已清理",
  "恢复系统代理": "[FigCN] 已还原系统原始网络设置",
};

document.querySelectorAll(".pop-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const label = btn.textContent?.trim() || "";
    btn.classList.remove("flash");
    void btn.offsetWidth;
    btn.classList.add("flash");
    setTimeout(() => btn.classList.remove("flash"), 280);
    if (actionLogs[label]) {
      appendLog(actionLogs[label]);
    }
  });
});

// KV 体积紫光双弧穹顶 + 极细星尘微粒（参考深空极光弧图）
const kvCanvas = document.getElementById("kvParticles");
if (kvCanvas && !prefersReducedMotion) {
  const ctx = kvCanvas.getContext("2d");
  const heroSection = kvCanvas.closest(".hero-center");
  const motePalette = [
    "255, 245, 255",
    "233, 213, 255",
    "192, 132, 252",
    "168, 85, 247",
  ];
  let motes = [];
  let width = 0;
  let height = 0;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let pointer = { x: 0.5, y: 0.5, targetX: 0.5, targetY: 0.5 };
  let time = 0;
  let rafId = 0;

  function spawnMote(randomY = false) {
    const spread = width * 0.72;
    const x = width * 0.5 + (Math.random() - 0.5) * spread;
    const normX = (x - width * 0.5) / (spread * 0.5);
    const arcY = height * 0.76 + normX * normX * height * 0.14;
    return {
      x,
      y: randomY ? height * (0.28 + Math.random() * 0.62) : arcY + (Math.random() - 0.5) * 40,
      vx: (Math.random() - 0.5) * 0.14,
      vy: -0.18 - Math.random() * 0.34,
      radius: 0.55 + Math.random() * 1.15,
      alpha: 0.16 + Math.random() * 0.52,
      phase: Math.random() * Math.PI * 2,
      twinkle: 0.015 + Math.random() * 0.025,
      color: motePalette[Math.floor(Math.random() * motePalette.length)],
    };
  }

  function initParticles() {
    const rect = kvCanvas.getBoundingClientRect();
    width = Math.max(rect.width, 320);
    height = Math.max(rect.height, 400);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    kvCanvas.width = Math.floor(width * dpr);
    kvCanvas.height = Math.floor(height * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = width < 640 ? 36 : 72;
    motes = Array.from({ length: count }, () => spawnMote(true));
  }

  function drawVolumetricArc(cx, cy, rx, ry, innerColor, midColor, outerColor) {
    if (!ctx) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const grad = ctx.createRadialGradient(0, 0, rx * 0.18, 0, 0, rx);
    grad.addColorStop(0, innerColor);
    grad.addColorStop(0.45, midColor);
    grad.addColorStop(0.78, outerColor);
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function renderParticles() {
    if (!ctx) return;
    time += 0.012;
    pointer.x += (pointer.targetX - pointer.x) * 0.04;
    pointer.y += (pointer.targetY - pointer.y) * 0.04;

    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";

    const shiftX = (pointer.x - 0.5) * 34;
    const shiftY = (pointer.y - 0.5) * 18;
    const breath = Math.sin(time) * 0.06;

    // 底层宽阔深紫氛围光穹
    drawVolumetricArc(
      width * 0.5 + shiftX * 0.4,
      height * 0.88 + shiftY * 0.3,
      width * 0.44,
      height * (0.42 + breath * 0.25),
      "rgba(124, 58, 237, 0.34)",
      "rgba(109, 40, 217, 0.18)",
      "rgba(76, 29, 149, 0.04)"
    );

    // 上层主发光紫白弧带
    drawVolumetricArc(
      width * 0.5 + shiftX * 0.75,
      height * 0.76 + Math.sin(time * 0.8) * 6 + shiftY * 0.45,
      width * 0.31,
      height * (0.21 + breath * 0.15),
      "rgba(248, 236, 255, 0.38)",
      "rgba(168, 85, 247, 0.26)",
      "rgba(124, 58, 237, 0.03)"
    );

    // 下层次级回响紫光弧带（呼应参考图双弧层次）
    drawVolumetricArc(
      width * 0.5 - shiftX * 0.5,
      height * 0.89 + Math.cos(time * 0.7) * 5 + shiftY * 0.35,
      width * 0.27,
      height * 0.17,
      "rgba(233, 213, 255, 0.26)",
      "rgba(147, 51, 234, 0.20)",
      "rgba(88, 28, 135, 0.02)"
    );

    // 从紫光穹顶缓缓升起、渐隐的极细微光星尘（无连线）
    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      m.phase += m.twinkle;
      m.x += m.vx + Math.sin(time + m.phase) * 0.08;
      m.y += m.vy;

      const heightProgress = Math.max(0, Math.min(1, (m.y - height * 0.15) / (height * 0.75)));
      const fadeEnvelope = Math.sin(heightProgress * Math.PI);
      const currentAlpha = Math.max(0, (m.alpha + Math.sin(m.phase) * 0.18) * fadeEnvelope);

      if (m.y < height * 0.12 || currentAlpha <= 0.01) {
        motes[i] = spawnMote(false);
        continue;
      }

      ctx.beginPath();
      ctx.arc(m.x + shiftX * 0.25, m.y + shiftY * 0.2, m.radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${m.color}, ${currentAlpha.toFixed(3)})`;
      ctx.fill();
    }

    ctx.globalCompositeOperation = "source-over";

    if (!document.hidden) {
      rafId = window.requestAnimationFrame(renderParticles);
    }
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

  window.addEventListener("resize", initParticles);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(renderParticles);
    }
  });

  initParticles();
  rafId = window.requestAnimationFrame(renderParticles);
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

// 顶部阅读进度条 + 预览图滚动 3D 视差
let tiltX = 0;
let tiltY = 0;
let ticking = false;

function updateScrollEffects() {
  const scrollTop = window.scrollY || document.documentElement.scrollTop;
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
  const progress = maxScroll > 0 ? Math.min(100, (scrollTop / maxScroll) * 100) : 0;

  document.documentElement.style.setProperty("--scroll-progress", `${progress.toFixed(2)}%`);
  headerEl?.classList.toggle("scrolled", scrollTop > 20);

  if (stageFrame && !prefersReducedMotion) {
    const rect = stageFrame.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const centerRatio = Math.max(-1, Math.min(1, (rect.top + rect.height * 0.35 - vh * 0.5) / vh));
    const scrollRotateX = Math.max(0, centerRatio * 5.5);
    const scale = 1 - Math.abs(centerRatio) * 0.025;
    stageFrame.style.transform = `rotateX(${(scrollRotateX + tiltX).toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
  }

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

if (stageFrame && !prefersReducedMotion) {
  stageFrame.addEventListener("mousemove", (e) => {
    const rect = stageFrame.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    tiltY = nx * 2.4;
    tiltX = -ny * 1.8;
    if (!ticking) {
      window.requestAnimationFrame(updateScrollEffects);
      ticking = true;
    }
  });

  stageFrame.addEventListener("mouseleave", () => {
    tiltX = 0;
    tiltY = 0;
    if (!ticking) {
      window.requestAnimationFrame(updateScrollEffects);
      ticking = true;
    }
  });
}

updateScrollEffects();

// Windows 测试版下载提示弹窗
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
