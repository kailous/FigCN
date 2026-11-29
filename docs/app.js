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

// KV 背景粒子动效（高分屏适配 + 鼠标轻交互）
const kvCanvas = document.getElementById("kvParticles");
if (kvCanvas && !prefersReducedMotion) {
  const ctx = kvCanvas.getContext("2d");
  const heroSection = kvCanvas.closest(".hero-center");
  const palette = [
    "255, 255, 255",
    "130, 165, 255",
    "168, 85, 247",
    "52, 211, 153",
  ];
  let particles = [];
  let width = 0;
  let height = 0;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let pointer = { x: -9999, y: -9999, active: false };
  let rafId = 0;

  function initParticles() {
    const rect = kvCanvas.getBoundingClientRect();
    width = Math.max(rect.width, 320);
    height = Math.max(rect.height, 360);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    kvCanvas.width = Math.floor(width * dpr);
    kvCanvas.height = Math.floor(height * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = width < 640 ? 34 : 64;
    particles = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.28,
      vy: -0.14 - Math.random() * 0.32,
      radius: 0.9 + Math.random() * 1.9,
      alpha: 0.18 + Math.random() * 0.45,
      phase: Math.random() * Math.PI * 2,
      twinkle: 0.012 + Math.random() * 0.02,
      color: palette[Math.floor(Math.random() * palette.length)],
    }));
  }

  function renderParticles() {
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < particles.length; i += 1) {
      const p = particles[i];
      p.phase += p.twinkle;
      p.x += p.vx;
      p.y += p.vy;

      if (pointer.active) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const distSq = dx * dx + dy * dy;
        const maxDist = 140;
        if (distSq > 1 && distSq < maxDist * maxDist) {
          const dist = Math.sqrt(distSq);
          const force = ((maxDist - dist) / maxDist) * 0.35;
          p.x += (dx / dist) * force;
          p.y += (dy / dist) * force;
        }
      }

      if (p.y < -12) {
        p.y = height + 12;
        p.x = Math.random() * width;
      }
      if (p.x < -12) p.x = width + 12;
      if (p.x > width + 12) p.x = -12;

      const currentAlpha = Math.max(0.08, p.alpha + Math.sin(p.phase) * 0.16);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.color}, ${currentAlpha.toFixed(3)})`;
      ctx.fill();

      // 靠近的粒子之间绘出极淡星尘连线
      for (let j = i + 1; j < particles.length; j += 1) {
        const q = particles[j];
        const dx = p.x - q.x;
        const dy = p.y - q.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 10000) {
          const lineAlpha = (1 - Math.sqrt(d2) / 100) * 0.085;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
          ctx.strokeStyle = `rgba(180, 200, 255, ${lineAlpha.toFixed(3)})`;
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }
    }

    if (!document.hidden) {
      rafId = window.requestAnimationFrame(renderParticles);
    }
  }

  heroSection?.addEventListener("mousemove", (e) => {
    const rect = kvCanvas.getBoundingClientRect();
    pointer.x = e.clientX - rect.left;
    pointer.y = e.clientY - rect.top;
    pointer.active = true;
  });

  heroSection?.addEventListener("mouseleave", () => {
    pointer.active = false;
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
