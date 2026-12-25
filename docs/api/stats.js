import { isStatsAdmin } from "../stats-auth.js";
import { neon } from "@neondatabase/serverless";

const REPO = "kailous/FigCN";
let tableReady = false;

const REFERRER_LABELS = {
  direct: "直接访问 / 书签 / App",
  github: "GitHub",
  sspai: "少数派",
  zhihu: "知乎",
  juejin: "掘金",
  csdn: "CSDN",
  xhs: "小红书",
  uisdc: "优设网",
  v2ex: "V2EX",
  google: "Google 搜索",
  bing: "Bing 搜索",
  baidu: "百度搜索",
  wechat: "微信生态",
  other: "其他外链",
};

function getChinaDateStr(date = new Date()) {
  const cn = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return cn.toISOString().slice(0, 10);
}

async function ensureTable(sql) {
  if (tableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_daily_stats (
      day DATE PRIMARY KEY,
      total_downloads INT NOT NULL DEFAULT 0,
      macos_downloads INT NOT NULL DEFAULT 0,
      windows_downloads INT NOT NULL DEFAULT 0,
      stars INT NOT NULL DEFAULT 0,
      forks INT NOT NULL DEFAULT 0,
      forum_posts INT NOT NULL DEFAULT 0,
      captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    INSERT INTO figcn_daily_stats (day, total_downloads, macos_downloads, windows_downloads, stars, forks, forum_posts)
    VALUES ('2026-12-19', 265, 143, 122, 13, 2, 1)
    ON CONFLICT (day) DO NOTHING
  `;
  tableReady = true;
}

async function fetchGitHubSnapshot() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "FigCN-Stats-Collector",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const [repoRes, relRes] = await Promise.all([
    fetch(`https://api.github.com/repos/${REPO}`, { headers }),
    fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, { headers }),
  ]);

  if (!repoRes.ok || !relRes.ok) {
    throw new Error(`GitHub API error: repo=${repoRes.status}, releases=${relRes.status}`);
  }

  const [repo, releasesRaw] = await Promise.all([repoRes.json(), relRes.json()]);

  let totalDownloads = 0;
  let macosDownloads = 0;
  let windowsDownloads = 0;
  const releases = [];
  const nowMs = Date.now();

  for (const rel of Array.isArray(releasesRaw) ? releasesRaw : []) {
    let relMac = 0;
    let relWin = 0;
    let relOther = 0;
    for (const a of Array.isArray(rel.assets) ? rel.assets : []) {
      const name = String(a.name || "").toLowerCase();
      const cnt = Number(a.download_count || 0);
      if (name.includes("mac") || name.endsWith(".dmg")) {
        relMac += cnt;
      } else if (name.includes("win") || name.endsWith(".exe") || name.endsWith(".msi")) {
        relWin += cnt;
      } else {
        relOther += cnt;
      }
    }
    const relTotal = relMac + relWin + relOther;
    totalDownloads += relTotal;
    macosDownloads += relMac;
    windowsDownloads += relWin;

    const pubMs = rel.published_at ? new Date(rel.published_at).getTime() : nowMs;
    const daysLive = Math.max(1, (nowMs - pubMs) / (24 * 3600 * 1000));

    releases.push({
      tag: rel.tag_name || "",
      publishedAt: String(rel.published_at || "").slice(0, 10),
      total: relTotal,
      macos: relMac,
      windows: relWin,
      dailyRate: Math.round((relTotal / daysLive) * 10) / 10,
    });
  }

  for (const r of releases) {
    r.sharePct = totalDownloads > 0 ? Math.round((r.total / totalDownloads) * 1000) / 10 : 0;
  }

  return {
    stars: Number(repo.stargazers_count || 0),
    forks: Number(repo.forks_count || 0),
    openIssues: Number(repo.open_issues_count || 0),
    watchers: Number(repo.subscribers_count || repo.watchers_count || 0),
    totalDownloads,
    macosDownloads,
    windowsDownloads,
    releases,
  };
}

async function fetchCommunityDetails(sql) {
  try {
    const [postAgg] = await sql`
      SELECT
        COUNT(*)::int AS total_posts,
        COALESCE(SUM(likes), 0)::int AS total_likes,
        COALESCE(SUM(views), 0)::int AS total_views,
        COALESCE(ROUND(AVG(CASE WHEN category = 'review' THEN rating END)::numeric, 1), 0)::float AS avg_rating,
        COUNT(*) FILTER (WHERE category = 'bug' AND status = 'open')::int AS open_bugs,
        COUNT(*) FILTER (WHERE category = 'bug' AND status = 'resolved')::int AS resolved_bugs
      FROM figcn_feedback
    `;
    const [replyAgg] = await sql`SELECT COUNT(*)::int AS total_replies FROM figcn_replies`;
    const catRows = await sql`
      SELECT category, COUNT(*)::int AS c FROM figcn_feedback GROUP BY category
    `;
    const byCategory = {};
    for (const r of catRows) byCategory[r.category] = r.c;

    return {
      totalPosts: postAgg?.total_posts || 0,
      totalReplies: replyAgg?.total_replies || 0,
      totalLikes: postAgg?.total_likes || 0,
      totalViews: postAgg?.total_views || 0,
      avgRating: postAgg?.avg_rating || 0,
      openBugs: postAgg?.open_bugs || 0,
      resolvedBugs: postAgg?.resolved_bugs || 0,
      byCategory,
    };
  } catch {
    return null;
  }
}

async function fetchSiteFunnel(sql, today) {
  try {
    const todayEventsRows = await sql`
      SELECT event, count FROM figcn_site_events WHERE day = ${today}::date
    `;
    const weekEventsRows = await sql`
      SELECT event, COALESCE(SUM(count), 0)::int AS total
      FROM figcn_site_events
      WHERE day >= (${today}::date - INTERVAL '6 days')
      GROUP BY event
    `;
    const refRows = await sql`
      SELECT source, COALESCE(SUM(count), 0)::int AS total
      FROM figcn_site_referrers
      WHERE day >= (${today}::date - INTERVAL '6 days')
      GROUP BY source
      ORDER BY total DESC
      LIMIT 12
    `;

    const emptyMap = () => ({
      pv: 0,
      dl_mac: 0,
      dl_win: 0,
      open_wechat: 0,
      click_community: 0,
      click_star: 0,
    });
    const todayMap = emptyMap();
    for (const r of todayEventsRows) todayMap[r.event] = Number(r.count || 0);

    const last7dMap = emptyMap();
    for (const r of weekEventsRows) last7dMap[r.event] = Number(r.total || 0);

    const refTotal = refRows.reduce((acc, r) => acc + Number(r.total || 0), 0);
    const referrers7d = refRows.map((r) => ({
      source: r.source,
      label: REFERRER_LABELS[r.source] || r.source,
      count: Number(r.total || 0),
      pct: refTotal > 0 ? Math.round((Number(r.total || 0) / refTotal) * 1000) / 10 : 0,
    }));

    return {
      today: todayMap,
      last7d: last7dMap,
      referrers7d,
    };
  } catch {
    return null;
  }
}

async function fetchRulePulls(sql, today) {
  try {
    return await sql`
      SELECT d::date::text AS day, COALESCE(p.pulls, 0)::int AS pulls
      FROM generate_series(
        GREATEST((SELECT min(day) FROM figcn_rule_pulls), ${today}::date - 13),
        ${today}::date, interval '1 day'
      ) AS days(d)
      LEFT JOIN figcn_rule_pulls p ON p.day = d::date
      WHERE EXISTS (SELECT 1 FROM figcn_rule_pulls)
      ORDER BY d
    `;
  } catch (error) {
    return error.code === "42P01" ? [] : null;
  }
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const auth = req.headers.authorization;
  const cron = req.method === "GET" && req.query?.cron === "1" &&
    (process.env.CRON_SECRET ? auth === "Bearer " + process.env.CRON_SECRET :
      req.headers["user-agent"] === "vercel-cron/1.0");
  if (!cron && !isStatsAdmin(auth, process.env.ADMIN_TOKEN)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="FigCN Stats", charset="UTF-8"');
    return res.status(401).json({ error: "Private" });
  }

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(503).json({ error: "数据库未配置" });
  }

  const sql = neon(dbUrl);

  try {
    await ensureTable(sql);

    const today = getChinaDateStr();
    const forceRefresh = req.query?.refresh === "1" || req.query?.cron === "1";

    const [todayRow] = await sql`
      SELECT day::text AS day, total_downloads, macos_downloads, windows_downloads,
             stars, forks, forum_posts, captured_at
      FROM figcn_daily_stats
      WHERE day = ${today}::date
    `;

    const staleMs = 30 * 60 * 1000;
    const isStale =
      !todayRow ||
      Date.now() - new Date(todayRow.captured_at).getTime() > staleMs;

    let releases = [];
    let repoMeta = { openIssues: null, watchers: null };
    let liveError = null;

    if (forceRefresh || isStale) {
      try {
        const gh = await fetchGitHubSnapshot();
        releases = gh.releases;
        repoMeta = { openIssues: gh.openIssues, watchers: gh.watchers };

        let forumPosts = 0;
        try {
          const [cnt] = await sql`SELECT COUNT(*)::int AS c FROM figcn_feedback`;
          forumPosts = cnt?.c || 0;
        } catch {
          forumPosts = 0;
        }

        await sql`
          INSERT INTO figcn_daily_stats
            (day, total_downloads, macos_downloads, windows_downloads, stars, forks, forum_posts, captured_at)
          VALUES
            (${today}::date, ${gh.totalDownloads}, ${gh.macosDownloads}, ${gh.windowsDownloads},
             ${gh.stars}, ${gh.forks}, ${forumPosts}, NOW())
          ON CONFLICT (day) DO UPDATE SET
            total_downloads = EXCLUDED.total_downloads,
            macos_downloads = EXCLUDED.macos_downloads,
            windows_downloads = EXCLUDED.windows_downloads,
            stars = EXCLUDED.stars,
            forks = EXCLUDED.forks,
            forum_posts = EXCLUDED.forum_posts,
            captured_at = NOW()
        `;
      } catch (err) {
        liveError = err?.message || "GitHub 拉取失败，已展示最近快照";
      }
    } else if (req.query?.withReleases === "1") {
      try {
        const gh = await fetchGitHubSnapshot();
        releases = gh.releases;
        repoMeta = { openIssues: gh.openIssues, watchers: gh.watchers };
      } catch {
        // Optional release breakdown
      }
    }

    // Even a spoofed scheduler request must never return dashboard data.
    if (cron) return res.status(liveError ? 503 : 204).end();

    const [rows, community, site, rulePulls] = await Promise.all([
      sql`
        SELECT day::text AS day, total_downloads, macos_downloads, windows_downloads,
               stars, forks, forum_posts, captured_at
        FROM figcn_daily_stats
        ORDER BY day ASC
        LIMIT 365
      `,
      fetchCommunityDetails(sql),
      fetchSiteFunnel(sql, today),
      fetchRulePulls(sql, today),
    ]);

    const daily = rows.map((r, idx) => {
      const prev = idx > 0 ? rows[idx - 1] : null;
      return {
        day: r.day,
        totalDownloads: Number(r.total_downloads || 0),
        macosDownloads: Number(r.macos_downloads || 0),
        windowsDownloads: Number(r.windows_downloads || 0),
        deltaDownloads: prev ? Math.max(0, Number(r.total_downloads) - Number(prev.total_downloads)) : 0,
        deltaMacos: prev ? Math.max(0, Number(r.macos_downloads) - Number(prev.macos_downloads)) : 0,
        deltaWindows: prev ? Math.max(0, Number(r.windows_downloads) - Number(prev.windows_downloads)) : 0,
        stars: Number(r.stars || 0),
        deltaStars: prev ? Math.max(0, Number(r.stars) - Number(prev.stars)) : 0,
        forks: Number(r.forks || 0),
        forumPosts: Number(r.forum_posts || 0),
        capturedAt: r.captured_at,
      };
    });

    const latest = daily.length > 0 ? daily[daily.length - 1] : null;
    const growthDays = daily.slice(1);
    const recent7 = growthDays.slice(-7);
    const avg7dDownloads = recent7.length > 0
      ? Math.round((recent7.reduce((s, d) => s + d.deltaDownloads, 0) / recent7.length) * 10) / 10
      : 0;

    let peakDay = null;
    for (const d of growthDays) {
      if (!peakDay || d.deltaDownloads > peakDay.delta) {
        peakDay = { day: d.day, delta: d.deltaDownloads };
      }
    }

    const starRate = latest && latest.totalDownloads > 0
      ? Math.round((latest.stars / latest.totalDownloads) * 1000) / 10
      : 0;

    return res.status(200).json({
      ok: true,
      today,
      latest,
      summary: {
        avg7dDownloads,
        peakDay,
        starRate,
        openIssues: repoMeta.openIssues,
        watchers: repoMeta.watchers,
      },
      daily,
      releases,
      community,
      site,
      rulePulls,
      liveError,
    });
  } catch (err) {
    console.error("stats api error:", err);
    return res.status(500).json({ error: "统计服务暂时异常，请稍后再试" });
  }
}
