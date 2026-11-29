const mockBtn = document.getElementById("mockToggleBtn");
const mockStatus = document.getElementById("mockStatus");
const mockStatusText = document.getElementById("mockStatusText");
const mockLog = document.getElementById("mockLog");
const mockLogBtn = document.getElementById("mockLogBtn");
let running = true;

mockBtn?.addEventListener("click", () => {
  running = !running;
  mockBtn.textContent = running ? "停止代理并恢复网络" : "启动汉化代理";
  mockBtn.classList.toggle("idle", !running);
  mockStatus?.classList.toggle("idle", !running);
  if (mockStatusText) {
    mockStatusText.textContent = running ? "运行中" : "未启动";
  }
});

mockLogBtn?.addEventListener("click", () => {
  const open = mockLog?.classList.toggle("open");
  mockLogBtn.textContent = open ? "隐藏日志" : "查看日志";
});
