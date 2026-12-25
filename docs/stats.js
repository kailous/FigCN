(function () {
  const syncTimeEl = document.getElementById("syncTime");
  const refreshBtn = document.getElementById("refreshBtn");
  const exportBtn = document.getElementById("exportBtn");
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

  const kpiAvg7d = document.getElementById("kpiAvg7d");
  const kpiPeak = document.getElementById("kpiPeak");
  const kpiStarRate = document.getElementById("kpiStarRate");
  const kpiIssues = document.getElementById("kpiIssues");
  const kpiSitePv = document.getElementById("kpiSitePv");
  const kpiSiteConv = document.getElementById("kpiSiteConv");
  const kpiCommHealth = document.getElementById("kpiCommHealth");
  const kpiCommMeta = document.getElementById("kpiCommMeta");

  const dlChartEl = document.getElementById("dlChart");
  const starChartEl = document.getElementById("starChart");
  const funnelListEl = document.getElementById("funnelList");
  const funnelTodayTag = document.getElementById("funnelTodayTag");
  const referrerListEl = document.getElementById("referrerList");
  const communityCatListEl = document.getElementById("communityCatList");
  const dailyTbody = document.getElementById("dailyTbody");
  const releaseTbody = document.getElementById("releaseTbody");
  const segBtns = document.querySelectorAll(".seg-btn");

  const CAT_LABELS = {
    review: { name: "使用评价", color: "#fbbf24" },
    bug: { name: "Bug 反馈", color: "#f87171" },
    feature: { name: "功能建议", color: "#38bdf8" },
    help: { name: "问题求助", color: "#a78bfa" },
    news: { name: "官方动态", color: "#34d399" },
    chat: { name: "经验交流", color: "#94a3b8" },
  };

  let cachedData = null;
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
    const W = container.clientWidth || 640;
    const H = opts.count ? 164 : 245;
    const padL = 44;
    const padR = 26;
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

    const slotW = plotW / points.length;
    const xOf = (i) => {
      if (opts.type === "bar") return padL + (i + 0.5) * slotW;
      return points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
    };
    const yOf = (v) => padT + plotH - ((v - minV) / span) * plotH;

    const gridCount = Math.min(4, span);
    let gridSvg = "";
    for (let g = 0; g <= gridCount; g++) {
      const y = padT + (g / gridCount) * plotH;
      const val = Math.round(maxV - (g / gridCount) * span);
      gridSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" stroke-width="1" />`;
      gridSvg += `<text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="11">${val}</text>`;
    }

    const step = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 56))));
    let xLabelsSvg = "";
    points.forEach((p, i) => {
      if (i === points.length - 1 || (i % step === 0 && i + step <= points.length - 1)) {
        const x = xOf(i);
        const label = p.label.slice(5);
        xLabelsSvg += `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#94a3b8" font-size="11">${label}</text>`;
      }
    });

    const color = opts.color || "#38bdf8";
    const gradId = opts.gradId || "g1";
    let bodySvg = "";

    if (opts.type === "bar") {
      const barW = Math.min(36, Math.max(1, slotW * 0.52));
      points.forEach((p, i) => {
        const x = xOf(i) - barW / 2;
        const y = yOf(p.value);
        const bh = Math.max(2, padT + plotH - y);
        bodySvg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${color}" fill-opacity="0.85"><title>${p.label}: ${opts.count ? "" : "+"}${p.value}</title></rect>`;
        if (slotW >= 36) bodySvg += `<text x="${xOf(i).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-size="11">${opts.count ? p.value : p.value > 0 ? `+${p.value}` : "0"}</text>`;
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
        if (plotW / points.length >= 40 || i === points.length - 1 || i === 0) {
          bodySvg += `<text x="${cx}" y="${(yOf(p.value) - 10).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-size="11">${p.value}</text>`;
        }
      });
    }

    container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${opts.aria || "趋势图"}">${gridSvg}${xLabelsSvg}${bodySvg}</svg>`;
  }

  function renderDualSplitChart(container, daily) {
    const W = container.clientWidth || 640;
    const H = 245;
    const padL = 44;
    const padR = 26;
    const padT = 26;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (!daily || daily.length === 0) {
      container.innerHTML = '<div style="color:var(--muted);padding:40px 0;text-align:center;">暂无快照数据</div>';
      return;
    }

    const maxV = Math.max(...daily.map((d) => Math.max(d.deltaMacos || 0, d.deltaWindows || 0)), 1);
    const xOf = (i) =>
      daily.length === 1 ? padL + plotW / 2 : padL + (i / (daily.length - 1)) * plotW;
    const yOf = (v) => padT + plotH - (v / maxV) * plotH;

    let gridSvg = "";
    for (let g = 0; g <= 4; g++) {
      const y = padT + (g / 4) * plotH;
      const val = Math.round(maxV - (g / 4) * maxV);
      gridSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" stroke-width="1" />`;
      gridSvg += `<text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="11">${val}</text>`;
    }

    const step = Math.max(1, Math.ceil(daily.length / Math.max(2, Math.floor(plotW / 56))));
    let xLabelsSvg = "";
    daily.forEach((d, i) => {
      if (i === daily.length - 1 || (i % step === 0 && i + step <= daily.length - 1)) {
        xLabelsSvg += `<text x="${xOf(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#94a3b8" font-size="11">${d.day.slice(5)}</text>`;
      }
    });

    const macCoords = daily.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.deltaMacos || 0).toFixed(1)}`);
    const winCoords = daily.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.deltaWindows || 0).toFixed(1)}`);

    let bodySvg = `
      <g font-size="11" fill="#cbd5e1">
        <circle cx="${padL + 6}" cy="11" r="4" fill="#38bdf8" /><text x="${padL + 15}" y="15">macOS 日增</text>
        <circle cx="${padL + 96}" cy="11" r="4" fill="#a78bfa" /><text x="${padL + 105}" y="15">Windows 日增</text>
      </g>
      <path d="M ${macCoords.join(" L ")}" fill="none" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M ${winCoords.join(" L ")}" fill="none" stroke="#a78bfa" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    `;

    daily.forEach((d, i) => {
      const cx = xOf(i).toFixed(1);
      const ym = yOf(d.deltaMacos || 0).toFixed(1);
      const yw = yOf(d.deltaWindows || 0).toFixed(1);
      bodySvg += `<circle cx="${cx}" cy="${ym}" r="3.8" fill="#0b0f19" stroke="#38bdf8" stroke-width="2"><title>${d.day} macOS: +${d.deltaMacos || 0}</title></circle>`;
      bodySvg += `<circle cx="${cx}" cy="${yw}" r="3.8" fill="#0b0f19" stroke="#a78bfa" stroke-width="2"><title>${d.day} Windows: +${d.deltaWindows || 0}</title></circle>`;
    });

    container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="双端每日新增对比图">${gridSvg}${xLabelsSvg}${bodySvg}</svg>`;
  }

  function renderDownloadChart() {
    if (dlMode === "split") {
      renderDualSplitChart(dlChartEl, cachedDaily);
      return;
    }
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

  function renderRulePulls(rows) {
    const summary = document.getElementById("pullSummary");
    const chart = document.getElementById("pullChart");
    if (!rows?.length) {
      chart.replaceChildren();
      summary.textContent = rows ? "等待首次规则拉取" : "拉取统计暂不可用";
      return;
    }
    const today = rows.at(-1).pulls;
    const yesterday = rows.at(-2)?.pulls;
    summary.textContent = `今日 ${today.toLocaleString()} 次` +
      (yesterday == null ? "" : ` · 昨日 ${yesterday.toLocaleString()} 次`);
    if (rows.length === 1) {
      chart.replaceChildren();
      return;
    }
    renderLineOrBarSvg(chart, rows.map(r => ({ label: r.day, value: r.pulls })), {
      type: "bar", color: "#34d399", aria: "每日增强规则请求次数", count: true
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

  function renderBarList(el, items, emptyText) {
    if (!items || items.length === 0) {
      el.innerHTML = `<div style="color:var(--muted);font-size:13px;padding:12px 0;">${emptyText}</div>`;
      return;
    }
    el.innerHTML = items
      .map(
        (it) => `
      <div>
        <div class="bar-row-head">
          <span class="bar-row-label">${it.label}</span>
          <span class="bar-row-val">${it.valText}</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill" style="width:${Math.max(it.pct, it.count > 0 ? 4 : 0)}%;background:${it.color};"></div>
        </div>
      </div>`
      )
      .join("");
  }

  function renderInsights(site, community) {
    // 1. 官网转化漏斗（近 7 日）
    if (site && site.last7d) {
      const w = site.last7d;
      const t = site.today || {};
      funnelTodayTag.textContent = `今日 PV ${t.pv || 0}`;
      const base = Math.max(w.pv || 0, 1);
      const totalDlClick = (w.dl_mac || 0) + (w.dl_win || 0);
      const funnelItems = [
        { label: "官网访问 PV", count: w.pv || 0, valText: `${w.pv || 0} 次（今日 ${t.pv || 0}）`, pct: w.pv > 0 ? 100 : 0, color: "#38bdf8" },
        { label: "点击下载 macOS", count: w.dl_mac || 0, valText: `${w.dl_mac || 0} 次（${w.pv > 0 ? ((w.dl_mac / base) * 100).toFixed(1) : "0.0"}%）`, pct: (w.dl_mac / base) * 100, color: "#60a5fa" },
        { label: "点击下载 Windows", count: w.dl_win || 0, valText: `${w.dl_win || 0} 次（${w.pv > 0 ? ((w.dl_win / base) * 100).toFixed(1) : "0.0"}%）`, pct: (w.dl_win / base) * 100, color: "#a78bfa" },
        { label: "打开微信交流群", count: w.open_wechat || 0, valText: `${w.open_wechat || 0} 次`, pct: (w.open_wechat / base) * 100, color: "#34d399" },
        { label: "进入社区论坛", count: w.click_community || 0, valText: `${w.click_community || 0} 次`, pct: (w.click_community / base) * 100, color: "#f472b6" },
        { label: "点击去点 Star", count: w.click_star || 0, valText: `${w.click_star || 0} 次`, pct: (w.click_star / base) * 100, color: "#fbbf24" },
      ];
      renderBarList(funnelListEl, funnelItems, "上线后将自动开始统计官网访问与点击数据");

      kpiSitePv.textContent = `${w.pv || 0} / ${t.pv || 0}`;
      const conv = w.pv > 0 ? ((totalDlClick / w.pv) * 100).toFixed(1) : "0.0";
      kpiSiteConv.textContent = `近7日下载点击 ${totalDlClick} 次（转化 ${conv}%）`;
    } else {
      funnelListEl.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:12px 0;">上线后将自动开始采集官网访问与转化数据</div>';
      kpiSitePv.textContent = "0 / 0";
      kpiSiteConv.textContent = "等待首批访问上报";
    }

    // 2. 来源渠道分布（近 7 日）
    const refs = site?.referrers7d || [];
    const refItems = refs.map((r, idx) => ({
      label: r.label,
      count: r.count,
      valText: `${r.count} 次（${r.pct}%）`,
      pct: r.pct,
      color: idx === 0 ? "#38bdf8" : idx === 1 ? "#34d399" : idx === 2 ? "#a78bfa" : "#64748b",
    }));
    renderBarList(referrerListEl, refItems, "暂无外链来源数据（无需 URL 参数，自动通过 referrer 归类）");

    // 3. 社区内容分类分布
    if (community) {
      const totalPosts = Math.max(community.totalPosts || 0, 1);
      const catItems = Object.entries(CAT_LABELS)
        .map(([key, meta]) => {
          const cnt = Number(community.byCategory?.[key] || 0);
          return {
            label: meta.name,
            count: cnt,
            valText: `${cnt} 篇（${((cnt / totalPosts) * 100).toFixed(0)}%）`,
            pct: (cnt / totalPosts) * 100,
            color: meta.color,
          };
        })
        .filter((x) => x.count > 0)
        .sort((a, b) => b.count - a.count);
      renderBarList(communityCatListEl, catItems, "暂无社区帖子");

      kpiCommHealth.textContent = `${community.avgRating || "—"} ★ · ${community.openBugs} Bug`;
      kpiCommMeta.textContent = `回复 ${community.totalReplies} · 浏览 ${community.totalViews} · 已修 Bug ${community.resolvedBugs}`;
    } else {
      communityCatListEl.innerHTML = '<div style="color:var(--muted);font-size:13px;">暂无社区数据</div>';
      kpiCommHealth.textContent = "—";
      kpiCommMeta.textContent = "—";
    }
  }

  function renderTables(daily, releases) {
    dailyTbody.innerHTML = "";
    const reversed = [...daily].reverse();
    reversed.forEach((d) => {
      const tr = document.createElement("tr");
      const deltaCell = d.deltaDownloads > 0 ? `<span class="num-pos">+${d.deltaDownloads}</span>` : "0";
      const macSub = d.deltaMacos > 0 ? `<span class="sub-delta">+${d.deltaMacos}</span>` : "";
      const winSub = d.deltaWindows > 0 ? `<span class="sub-delta">+${d.deltaWindows}</span>` : "";
      tr.innerHTML = `
        <td>${d.day}</td>
        <td><strong>${d.totalDownloads}</strong></td>
        <td>${deltaCell}</td>
        <td>${d.macosDownloads}${macSub}</td>
        <td>${d.windowsDownloads}${winSub}</td>
        <td>${d.stars}</td>
        <td>${d.forumPosts}</td>
      `;
      dailyTbody.appendChild(tr);
    });

    releaseTbody.innerHTML = "";
    if (!releases || releases.length === 0) {
      releaseTbody.innerHTML = '<tr><td colspan="7" style="color: var(--muted);">点击「立即刷新快照」拉取各版本明细</td></tr>';
      return;
    }
    releases.forEach((r) => {
      const tr = document.createElement("tr");
      const pct = Number(r.sharePct || 0);
      tr.innerHTML = `
        <td><strong>${r.tag}</strong></td>
        <td style="color:var(--muted);">${r.publishedAt}</td>
        <td><strong>${r.total}</strong></td>
        <td><span class="rel-share-track"><span class="rel-share-fill" style="width:${Math.min(100, pct)}%"></span></span>${pct}%</td>
        <td style="color:var(--muted);">${r.dailyRate ?? "—"}/天</td>
        <td>${r.macos}</td>
        <td>${r.windows}</td>
      `;
      releaseTbody.appendChild(tr);
    });
  }

  function buildMarkdownReport(data) {
    const today = data.today || new Date().toISOString().slice(0, 10);
    const l = data.latest || {};
    const s = data.summary || {};
    const c = data.community || {};
    const site = data.site || {};
    const w = site.last7d || {};
    const t = site.today || {};
    const total = l.totalDownloads || 0;
    const macPct = total > 0 ? Math.round(((l.macosDownloads || 0) / total) * 100) : 0;
    const winPct = 100 - macPct;
    const dlClicks7d = (w.dl_mac || 0) + (w.dl_win || 0);
    const conv7d = w.pv > 0 ? ((dlClicks7d / w.pv) * 100).toFixed(1) : "0.0";

    const lines = [
      `# FigCN 增长数据报告（${today}）`,
      ``,
      `> 导出时间：${new Date().toLocaleString("zh-CN")} · 数据来源：GitHub Releases + Neon 社区与官网统计`,
      ``,
      `## 一、核心增长概览`,
      `- **累计总下载量**：${total}（今日新增 +${l.deltaDownloads || 0}，其中 macOS +${l.deltaMacos || 0} / Windows +${l.deltaWindows || 0}）`,
      `- **近 7 日日均新增**：${s.avg7dDownloads ?? 0} 次/天${s.peakDay ? `（历史单日峰值：${s.peakDay.day}，+${s.peakDay.delta}）` : ""}`,
      `- **双端占比**：macOS ${l.macosDownloads || 0} (${macPct}%) / Windows ${l.windowsDownloads || 0} (${winPct}%)`,
      `- **GitHub Stars**：${l.stars || 0}（今日 +${l.deltaStars || 0} · Star 转化率 ${s.starRate ?? 0}% · Forks ${l.forks || 0}${s.openIssues != null ? ` · Open Issues ${s.openIssues}` : ""}）`,
      `- **社区概况**：总帖子 ${c.totalPosts ?? l.forumPosts ?? 0} · 总回复 ${c.totalReplies ?? 0} · 总浏览 ${c.totalViews ?? 0} · 评价均分 ${c.avgRating ?? "—"} ★ · 待处理 Bug ${c.openBugs ?? 0}（已修复 ${c.resolvedBugs ?? 0}）`,
      ``,
      `## 二、官网流量与点击转化（近 7 日）`,
      `- **官网访问 PV**：近 7 日 ${w.pv || 0}（今日 ${t.pv || 0}）`,
      `- **下载按钮点击**：macOS ${w.dl_mac || 0} 次 + Windows ${w.dl_win || 0} 次 = 合计 ${dlClicks7d} 次（点击转化率 ${conv7d}%）`,
      `- **互动点击**：打开微信群 ${w.open_wechat || 0} 次 · 进入社区 ${w.click_community || 0} 次 · 去点 Star ${w.click_star || 0} 次`,
      ``,
    ];

    if (site.referrers7d && site.referrers7d.length > 0) {
      lines.push(`### 来源渠道分布（近 7 日）`, `| 来源渠道 | 访问次数 | 占比 |`, `| --- | ---: | ---: |`);
      site.referrers7d.forEach((r) => lines.push(`| ${r.label} | ${r.count} | ${r.pct}% |`));
      lines.push(``);
    }

    if (data.releases && data.releases.length > 0) {
      lines.push(`## 三、各 Release 版本分发`, `| 版本 | 发布日期 | 合计 | 占比 | 日均 | macOS | Windows |`, `| --- | --- | ---: | ---: | ---: | ---: | ---: |`);
      data.releases.forEach((r) => {
        lines.push(`| ${r.tag} | ${r.publishedAt} | ${r.total} | ${r.sharePct ?? 0}% | ${r.dailyRate ?? "—"}/天 | ${r.macos} | ${r.windows} |`);
      });
      lines.push(``);
    }

    if (data.daily && data.daily.length > 0) {
      lines.push(`## 四、每日快照记录`, `| 日期 | 累计下载 | 日新增 | macOS（日增） | Windows（日增） | Star | 帖子 |`, `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
      [...data.daily].reverse().forEach((d) => {
        lines.push(`| ${d.day} | ${d.totalDownloads} | +${d.deltaDownloads} | ${d.macosDownloads} (+${d.deltaMacos || 0}) | ${d.windowsDownloads} (+${d.deltaWindows || 0}) | ${d.stars} | ${d.forumPosts} |`);
      });
      lines.push(``);
    }

    return lines.join("\n");
  }

  function exportReport() {
    if (!cachedData) return;
    const md = buildMarkdownReport(cachedData);
    const today = cachedData.today || new Date().toISOString().slice(0, 10);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `figcn-stats-report-${today}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const orig = exportBtn.textContent;
    exportBtn.textContent = "✅ 已导出 Markdown";
    setTimeout(() => { exportBtn.textContent = orig; }, 2200);
  }

  async function loadStats(forceRefresh) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "刷新中…";
    noticeBar.hidden = true;

    try {
      const qs = forceRefresh ? "?refresh=1" : "?withReleases=1";
      const res = await fetch(`/api/stats${qs}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "加载统计数据失败");
      }

      cachedData = data;
      cachedDaily = data.daily || [];
      const latest = data.latest;
      const summary = data.summary || {};

      if (data.liveError) {
        noticeBar.textContent = `⚠️ ${data.liveError}`;
        noticeBar.hidden = false;
      }

      if (latest) {
        syncTimeEl.textContent = `最近快照：${fmtDateTime(latest.capturedAt)}`;
        kpiTotal.textContent = latest.totalDownloads.toLocaleString();
        kpiTotalDelta.textContent = `今日新增 +${latest.deltaDownloads}（Mac +${latest.deltaMacos || 0} / Win +${latest.deltaWindows || 0}）`;
        kpiStars.textContent = latest.stars.toLocaleString();
        kpiStarsDelta.textContent = `今日新增 +${latest.deltaStars} · Fork ${latest.forks}`;

        const macPct = latest.totalDownloads > 0
          ? Math.round((latest.macosDownloads / latest.totalDownloads) * 100)
          : 50;
        const winPct = 100 - macPct;
        kpiSplit.textContent = `${macPct}% / ${winPct}%`;
        barMac.style.width = `${macPct}%`;
        barWin.style.width = `${winPct}%`;

        kpiPosts.textContent = latest.forumPosts.toLocaleString();
        kpiDays.textContent = `已持续追踪 ${cachedDaily.length} 天`;
      }

      kpiAvg7d.textContent = `${summary.avg7dDownloads ?? 0} /天`;
      kpiPeak.textContent = summary.peakDay
        ? `单日峰值 +${summary.peakDay.delta}（${summary.peakDay.day.slice(5)}）`
        : "峰值统计中";

      kpiStarRate.textContent = `${summary.starRate ?? 0}%`;
      kpiIssues.textContent = summary.openIssues != null
        ? `Open Issues ${summary.openIssues} · Watchers ${summary.watchers ?? 0}`
        : "点击刷新获取实时 Issues";

      renderDownloadChart();
      renderStarChart();
      renderRulePulls(data.rulePulls);
      renderInsights(data.site, data.community);
      renderTables(cachedDaily, data.releases);
    } catch (err) {
      noticeBar.textContent = `❌ ${err.message || "统计服务请求失败"}`;
      noticeBar.hidden = false;
    } finally {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "刷新快照";
    }
  }

  segBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      segBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      dlMode = btn.dataset.mode || "total";
      renderDownloadChart();
    });
  });

  refreshBtn.addEventListener("click", () => loadStats(true));
  exportBtn?.addEventListener("click", exportReport);
  new ResizeObserver(() => {
    if (!cachedData) return;
    renderDownloadChart();
    renderStarChart();
    renderRulePulls(cachedData.rulePulls);
  }).observe(document.querySelector(".stats-shell"));
  loadStats(false);
})();
