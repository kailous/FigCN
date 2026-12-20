(function () {
  const syncTimeEl = document.getElementById("syncTime");
  const refreshBtn = document.getElementById("refreshBtn");
  const noticeBar = document.getElementById("noticeBar");

  const kpiTotal = document.getElementById("kpiTotal");
  const kpiTotalDelta = document.getElementById("kpiTotalDelta");
  const kpiStars = document.getElementById("kpiStars");
  const kpiStarsDelta = document.getElementById("kpiStarsDelta");
  const kpiSplit = document.getElementById("kpiSplit");
  const barMac = document.getElementById("barMac");
  const barWin = document.getElementById("barWin");
  const kpiPosts = document.getElementById("kpiPosts");
  const kpiDays = document.getElementById("kpiDays");

  const dlChartEl = document.getElementById("dlChart");
  const starChartEl = document.getElementById("starChart");
  const dailyTbody = document.getElementById("dailyTbody");
  const releaseTbody = document.getElementById("releaseTbody");
  const segBtns = document.querySelectorAll(".seg-btn");

  let cachedDaily = [];
  let dlMode = "total";

  function fmtDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${m}-${day} ${hh}:${mm}`;
  }

  function renderLineOrBarSvg(container, points, opts) {
    const W = opts.width || 640;
    const H = opts.height || 240;
    const padL = 44;
    const padR = 20;
    const padT = 22;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (!points || points.length === 0) {
      container.innerHTML = '<div style="color:var(--muted);padding:40px 0;text-align:center;">暂无快照数据</div>';
      return;
    }

    const vals = points.map((p) => p.value);
    const maxV = Math.max(...vals, 1);
    const minV = opts.type === "bar" ? 0 : Math.max(0, Math.floor(Math.min(...vals) * 0.92));
    const span = Math.max(1, maxV - minV);

    const xOf = (i) =>
      points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
    const yOf = (v) => padT + plotH - ((v - minV) / span) * plotH;

    // Grid lines
    const gridCount = 4;
    let gridSvg = "";
    for (let g = 0; g <= gridCount; g++) {
      const y = padT + (g / gridCount) * plotH;
      const val = Math.round(maxV - (g / gridCount) * span);
      gridSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" stroke-width="1" />`;
      gridSvg += `<text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="11">${val}</text>`;
    }

    // X axis labels (max 7 ticks)
    const step = Math.max(1, Math.ceil(points.length / 7));
    let xLabelsSvg = "";
    points.forEach((p, i) => {
      if (i % step === 0 || i === points.length - 1) {
        const x = xOf(i);
        const label = p.label.slice(5);
        xLabelsSvg += `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#94a3b8" font-size="11">${label}</text>`;
      }
    });

    const color = opts.color || "#38bdf8";
    const gradId = opts.gradId || "g1";
    let bodySvg = "";

    if (opts.type === "bar") {
      const barW = Math.min(36, Math.max(8, (plotW / Math.max(points.length, 1)) * 0.52));
      points.forEach((p, i) => {
        const x = xOf(i) - barW / 2;
        const y = yOf(p.value);
        const bh = Math.max(2, padT + plotH - y);
        bodySvg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${color}" fill-opacity="0.85"><title>${p.label}: +${p.value}</title></rect>`;
        bodySvg += `<text x="${xOf(i).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-size="11">${p.value > 0 ? `+${p.value}` : "0"}</text>`;
      });
    } else {
      const coords = points.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.value).toFixed(1)}`);
      const areaD = `M ${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${coords.join(" L ")} L ${xOf(points.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
      const lineD = `M ${coords.join(" L ")}`;
      bodySvg += `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.32"/><stop offset="100%" stop-color="${color}" stop-opacity="0.01"/></linearGradient></defs>`;
      bodySvg += `<path d="${areaD}" fill="url(#${gradId})" />`;
      bodySvg += `<path d="${lineD}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />`;
      points.forEach((p, i) => {
        const cx = xOf(i).toFixed(1);
        const cy = yOf(p.value).toFixed(1);
        bodySvg += `<circle cx="${cx}" cy="${cy}" r="4" fill="#0b0f19" stroke="${color}" stroke-width="2.2"><title>${p.label}: ${p.value}</title></circle>`;
        if (points.length <= 14 || i === points.length - 1 || i === 0) {
          bodySvg += `<text x="${cx}" y="${(yOf(p.value) - 10).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-size="11">${p.value}</text>`;
        }
      });
    }

    container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${opts.aria || "趋势图"}">${gridSvg}${xLabelsSvg}${bodySvg}</svg>`;
  }

  function renderDownloadChart() {
    const pts = cachedDaily.map((d) => ({
      label: d.day,
      value: dlMode === "delta" ? d.deltaDownloads : d.totalDownloads,
    }));
    renderLineOrBarSvg(dlChartEl, pts, {
      width: 640,
      height: 245,
      type: dlMode === "delta" ? "bar" : "line",
      color: dlMode === "delta" ? "#34d399" : "#38bdf8",
      gradId: "dlGrad",
      aria: dlMode === "delta" ? "每日新增下载量柱状图" : "累计下载量折线图",
    });
  }

  function renderStarChart() {
    const pts = cachedDaily.map((d) => ({
      label: d.day,
      value: d.stars,
    }));
    renderLineOrBarSvg(starChartEl, pts, {
      width: 480,
      height: 245,
      type: "line",
      color: "#fbbf24",
      gradId: "starGrad",
      aria: "GitHub Star 增长折线图",
    });
  }

  function renderTables(daily, releases) {
    dailyTbody.innerHTML = "";
    const reversed = [...daily].reverse();
    reversed.forEach((d) => {
      const tr = document.createElement("tr");
      const deltaCell = d.deltaDownloads > 0 ? `<span class="num-pos">+${d.deltaDownloads}</span>` : "0";
      tr.innerHTML = `
        <td>${d.day}</td>
        <td><strong>${d.totalDownloads}</strong></td>
        <td>${deltaCell}</td>
        <td>${d.macosDownloads}</td>
        <td>${d.windowsDownloads}</td>
        <td>${d.stars}</td>
        <td>${d.forumPosts}</td>
      `;
      dailyTbody.appendChild(tr);
    });

    if (Array.isArray(releases) && releases.length > 0) {
      releaseTbody.innerHTML = "";
      releases.forEach((r) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><strong>${r.tag}</strong></td>
          <td style="color:var(--muted);">${r.publishedAt}</td>
          <td><strong>${r.total}</strong></td>
          <td>${r.macos}</td>
          <td>${r.windows}</td>
        `;
        releaseTbody.appendChild(tr);
      });
    } else if (releaseTbody.children.length === 0) {
      releaseTbody.innerHTML = '<tr><td colspan="5" style="color:var(--muted);">点击「立即刷新快照」获取实时版本明细</td></tr>';
    }
  }

  async function loadStats(forceRefresh) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "⏳ 同步中…";
    try {
      const qs = forceRefresh ? "?refresh=1&withReleases=1" : "?withReleases=1";
      const res = await fetch(`/api/stats${qs}`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.liveError) {
        noticeBar.hidden = false;
        noticeBar.textContent = `提示：${data.liveError}`;
      } else {
        noticeBar.hidden = true;
      }

      const latest = data.latest;
      cachedDaily = Array.isArray(data.daily) ? data.daily : [];

      if (latest) {
        kpiTotal.textContent = String(latest.totalDownloads);
        kpiTotalDelta.textContent = `今日新增 +${latest.deltaDownloads}`;
        kpiTotalDelta.className = latest.deltaDownloads > 0 ? "kpi-delta" : "kpi-delta muted";

        kpiStars.textContent = String(latest.stars);
        kpiStarsDelta.textContent = `今日新增 +${latest.deltaStars} · Fork ${latest.forks}`;
        kpiStarsDelta.className = latest.deltaStars > 0 ? "kpi-delta" : "kpi-delta muted";

        const tot = Math.max(1, latest.macosDownloads + latest.windowsDownloads);
        const macPct = Math.round((latest.macosDownloads / tot) * 100);
        const winPct = 100 - macPct;
        kpiSplit.textContent = `macOS ${macPct}% / Win ${winPct}%`;
        barMac.style.width = `${macPct}%`;
        barWin.style.width = `${winPct}%`;

        kpiPosts.textContent = String(latest.forumPosts);
        kpiDays.textContent = `已持续追踪 ${cachedDaily.length} 天`;
        syncTimeEl.textContent = `最近快照：${fmtDateTime(latest.capturedAt)}`;
      }

      renderDownloadChart();
      renderStarChart();
      renderTables(cachedDaily, data.releases);
    } catch (err) {
      noticeBar.hidden = false;
      noticeBar.textContent = `加载统计失败：${err?.message || "请稍后重试"}`;
    } finally {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "🔄 立即刷新快照";
    }
  }

  segBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      dlMode = btn.dataset.mode || "total";
      segBtns.forEach((b) => b.classList.toggle("active", b === btn));
      renderDownloadChart();
    });
  });

  refreshBtn.addEventListener("click", () => loadStats(true));

  loadStats(false);
})();
