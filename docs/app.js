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
  revealTargets.forEach((el, idx) => {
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
