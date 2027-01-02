const REPO = "kailous/FigCN";

function ghHeaders() {
  const headers = {
    "User-Agent": "FigCN-Website-ReleaseStatus",
    Accept: "application/vnd.github+json",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

async function fetchJson(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: ghHeaders(), signal: controller.signal });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    return { ok: true, status: res.status, data: await res.json() };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function summarizeJob(job) {
  const rawName = String(job.name || "");
  let label = rawName;
  if (rawName.includes("macOS")) label = "macOS 构建";
  else if (rawName.includes("Windows")) label = "Windows 构建";
  else if (rawName.includes("Release")) label = "发布安装包";

  const status = job.status || "queued";
  const conclusion = job.conclusion || null;

  if (status === "completed") {
    return {
      label,
      status,
      conclusion,
      percent: 100,
      step: conclusion === "success" ? "已完成" : "构建异常",
    };
  }

  if (status === "queued" || status === "waiting" || status === "pending") {
    return { label, status: "queued", conclusion: null, percent: 0, step: "排队等待中" };
  }

  const steps = Array.isArray(job.steps) ? job.steps : [];
  if (steps.length === 0) {
    return { label, status: "in_progress", conclusion: null, percent: 15, step: "准备环境中" };
  }
  const doneCount = steps.filter((s) => s.status === "completed").length;
  const activeStep = steps.find((s) => s.status === "in_progress");
  const percent = Math.min(95, Math.max(10, Math.round(((doneCount + 0.5) / steps.length) * 100)));
  return {
    label,
    status: "in_progress",
    conclusion: null,
    percent,
    step: activeStep?.name || "正在编译打包",
  };
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const rawVer = String(req.query?.version || "").trim().replace(/^v/i, "");
  if (!rawVer || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(rawVer)) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(400).json({ error: "Invalid version parameter" });
  }
  const tag = `v${rawVer}`;

  // 1. 检查目标 tag 的 GitHub Release 是否已发布且包含双平台安装包
  const relRes = await fetchJson(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
  if (relRes.ok && relRes.data) {
    const assets = Array.isArray(relRes.data.assets) ? relRes.data.assets : [];
    const macAsset = assets.find((a) => a.name === "FigCN-mac-arm64.zip");
    const intelAsset = assets.find((a) => a.name === "FigCN-mac-x86_64.zip");
    const winAsset = assets.find((a) => /win.*\.zip$/i.test(a.name || ""));
    if (macAsset && winAsset) {
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=120");
      return res.status(200).json({
        version: rawVer,
        tag,
        ready: true,
        building: false,
        progress: 100,
        stage: "构建已完成，可以立即下载",
        assets: {
          mac: true,
          win: true,
          intel: Boolean(intelAsset),
          intelUrl: intelAsset?.browser_download_url || null,
          macUrl: macAsset.browser_download_url,
          winUrl: winAsset.browser_download_url,
        },
        jobs: [],
        runUrl: relRes.data.html_url || `https://github.com/${REPO}/releases/tag/${tag}`,
      });
    }
  }

  // 2. 尚未发布完成：查询 GitHub Actions release.yml 实时构建进度 + 上一稳定版作为备用下载
  const [runsRes, latestRelRes] = await Promise.all([
    fetchJson(`https://api.github.com/repos/${REPO}/actions/workflows/release.yml/runs?per_page=5`),
    fetchJson(`https://api.github.com/repos/${REPO}/releases/latest`),
  ]);

  let fallback = null;
  if (latestRelRes.ok && latestRelRes.data) {
    const ltTag = String(latestRelRes.data.tag_name || "");
    const ltVer = ltTag.replace(/^v/i, "");
    const ltAssets = Array.isArray(latestRelRes.data.assets) ? latestRelRes.data.assets : [];
    const ltMac = ltAssets.find((a) => a.name === "FigCN-mac-arm64.zip");
    const ltIntel = ltAssets.find((a) => a.name === "FigCN-mac-x86_64.zip");
    const ltWin = ltAssets.find((a) => /win.*\.zip$/i.test(a.name || ""));
    if (ltVer && ltVer !== rawVer && (ltMac || ltWin)) {
      fallback = {
        version: ltVer,
        intelUrl: ltIntel?.browser_download_url || null,
        macUrl: ltMac?.browser_download_url || null,
        winUrl: ltWin?.browser_download_url || null,
      };
    }
  }

  const runs = Array.isArray(runsRes.data?.workflow_runs) ? runsRes.data.workflow_runs : [];
  const matchedRun = runs.find((run) => run.head_branch === tag ||
    String(run.display_title || "").split(/[^a-zA-Z0-9.-]+/).includes(tag));
  if (!matchedRun?.id || !["queued", "in_progress", "waiting", "pending"].includes(matchedRun.status)) {
    res.setHeader("Cache-Control", "no-store");
    const failed = matchedRun?.status === "completed" && matchedRun.conclusion !== "success";
    return res.status(200).json({
      version: rawVer, tag, ready: false, building: false, failed, unknown: !failed,
      runUrl: matchedRun?.html_url || "https://github.com/" + REPO + "/releases", fallback,
    });
  }

  let jobs = [];
  let progress = 12;
  let stage = "新版本正在云端队列准备构建，请稍候…";
  let failed = false;
  let runUrl = matchedRun?.html_url || `https://github.com/${REPO}/actions/workflows/release.yml`;

  if (matchedRun?.id) {
    const jobsRes = await fetchJson(`https://api.github.com/repos/${REPO}/actions/runs/${matchedRun.id}/jobs`);
    const rawJobs = Array.isArray(jobsRes.data?.jobs) ? jobsRes.data.jobs : [];
    jobs = rawJobs.map(summarizeJob);

    if (jobs.length > 0) {
      const totalPct = jobs.reduce((sum, j) => sum + j.percent, 0);
      progress = Math.min(98, Math.max(8, Math.round(totalPct / jobs.length)));
      failed = jobs.some((j) => j.status === "completed" && j.conclusion && j.conclusion !== "success");

      const active = jobs.filter((j) => j.status === "in_progress");
      if (failed) {
        stage = "云端构建出现异常，请稍后重试或先下载上一稳定版";
      } else if (active.length > 0) {
        stage = `正在执行：${active.map((j) => j.label).join("、")}`;
      } else if (jobs.every((j) => j.status === "completed")) {
        progress = 96;
        stage = "构建即将完成，正在同步 GitHub Release 下载链接…";
      } else {
        stage = "新版本正在云端排队构建中，预计 2~4 分钟完成";
      }
    } else if (matchedRun.status === "queued") {
      progress = 10;
      stage = "云端构建任务已触发，正在分配构建环境…";
    } else if (matchedRun.status === "in_progress") {
      progress = 25;
      stage = "正在云端编译 macOS 与 Windows 安装包…";
    }
  }

  res.setHeader("Cache-Control", "public, s-maxage=10, stale-while-revalidate=20");
  return res.status(200).json({
    version: rawVer,
    tag,
    ready: false,
    building: !failed,
    failed,
    progress,
    stage,
    assets: { mac: false, win: false },
    jobs,
    runUrl,
    fallback,
  });
}
