import { neon } from "@neondatabase/serverless";

const REPO = "kailous/FigCN";
let tableReady = false;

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
  // Seed verified 2026-12-19 baseline only if not present yet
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
    releases.push({
      tag: rel.tag_name || "",
      publishedAt: String(rel.published_at || "").slice(0, 10),
      total: relTotal,
      macos: relMac,
      windows: relWin,
    });
  }

  return {
    stars: Number(repo.stargazers_count || 0),
    forks: Number(repo.forks_count || 0),
    totalDownloads,
    macosDownloads,
    windowsDownloads,
    releases,
  };
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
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

    // Refresh if cron/manual refresh requested, or today not recorded yet, or last capture > 30 minutes ago
    const staleMs = 30 * 60 * 1000;
    const isStale =
      !todayRow ||
      Date.now() - new Date(todayRow.captured_at).getTime() > staleMs;

    let releases = [];
    let liveError = null;

    if (forceRefresh || isStale) {
      try {
        const gh = await fetchGitHubSnapshot();
        releases = gh.releases;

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
      } catch {
        // Optional release breakdown
      }
    }

    const rows = await sql`
      SELECT day::text AS day, total_downloads, macos_downloads, windows_downloads,
             stars, forks, forum_posts, captured_at
      FROM figcn_daily_stats
      ORDER BY day ASC
      LIMIT 365
    `;

    const daily = rows.map((r, idx) => {
      const prev = idx > 0 ? rows[idx - 1] : null;
      return {
        day: r.day,
        totalDownloads: Number(r.total_downloads || 0),
        macosDownloads: Number(r.macos_downloads || 0),
        windowsDownloads: Number(r.windows_downloads || 0),
        deltaDownloads: prev ? Math.max(0, Number(r.total_downloads) - Number(prev.total_downloads)) : 0,
        stars: Number(r.stars || 0),
        deltaStars: prev ? Math.max(0, Number(r.stars) - Number(prev.stars)) : 0,
        forks: Number(r.forks || 0),
        forumPosts: Number(r.forum_posts || 0),
        capturedAt: r.captured_at,
      };
    });

    const latest = daily.length > 0 ? daily[daily.length - 1] : null;

    return res.status(200).json({
      ok: true,
      today,
      latest,
      daily,
      releases,
      liveError,
    });
  } catch (err) {
    console.error("stats api error:", err);
    return res.status(500).json({ error: "统计服务暂时异常，请稍后再试" });
  }
}
