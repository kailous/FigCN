import { neon } from "@neondatabase/serverless";

const SITE = "https://figcn.rainforest.org.cn";

const STATIC_URLS = [
  { loc: `${SITE}/mcp.html`, lastmod: "2026-12-31" },
  { loc: `${SITE}/plugins.html`, lastmod: "2026-12-26" },
  { loc: `${SITE}/guides.html`, lastmod: "2026-12-26" },
  { loc: `${SITE}/figma-chinese-plugin-search.html`, lastmod: "2026-12-27" },
  { loc: `${SITE}/figma-plugin-sidebar.html`, lastmod: "2026-12-25" },
  { loc: `${SITE}/figma-mcp.html`, lastmod: "2026-12-31" },
  { loc: `${SITE}/figma-deepseek.html`, lastmod: "2026-12-30" },
  { loc: `${SITE}/figma-ai-edit-text.html`, lastmod: "2026-12-25" },
  { loc: `${SITE}/figma-upstream-proxy.html`, lastmod: "2026-12-30" },
  { loc: `${SITE}/`, lastmod: "2026-12-31", image: `${SITE}/preview.png` },
  { loc: `${SITE}/compare.html`, lastmod: "2026-12-30" },
  { loc: `${SITE}/help.html`, lastmod: "2026-12-31" },
  { loc: `${SITE}/community.html`, lastmod: "2026-12-21" },
  { loc: `${SITE}/changelog.html`, lastmod: "2026-12-31" },
  { loc: `${SITE}/figma-slow-fix.html`, lastmod: "2026-12-30" },
  { loc: `${SITE}/figma-chinese-fonts.html`, lastmod: "2026-12-27" },
  { loc: `${SITE}/figma-version-outdated.html`, lastmod: "2026-12-21" },
];

function toDateStr(val) {
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return "2026-12-19";
  return d.toISOString().slice(0, 10);
}

export default async function handler(req, res) {
  let postRows = [];
  let latestForumDate = "2026-12-19";

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (dbUrl) {
    try {
      const sql = neon(dbUrl);
      postRows = await sql`
        SELECT id, COALESCE(last_reply_at, created_at) AS updated_at
        FROM figcn_feedback
        ORDER BY updated_at DESC
        LIMIT 1000
      `;
      if (postRows.length > 0) {
        latestForumDate = toDateStr(postRows[0].updated_at);
      }
    } catch (err) {
      console.error("dynamic sitemap db error:", err);
    }
  }

  const staticEntries = STATIC_URLS.map((u) => {
    const mod = u.loc.endsWith("/community.html") ? latestForumDate : u.lastmod;
    const imgXml = u.image
      ? `\n    <image:image>\n      <image:loc>${u.image}</image:loc>\n    </image:image>`
      : "";
    return `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${mod}</lastmod>${imgXml}\n  </url>`;
  });

  const postEntries = postRows.map(
    (p) =>
      `  <url>\n    <loc>${SITE}/post/${p.id}</loc>\n    <lastmod>${toDateStr(p.updated_at)}</lastmod>\n  </url>`
  );

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${[...staticEntries, ...postEntries].join("\n")}
</urlset>`;

  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
  return res.status(200).send(xml);
}
