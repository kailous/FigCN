import crypto from "node:crypto";
import { neon } from "@neondatabase/serverless";

let tableReady = false;

async function ensureTable(sql) {
  if (tableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_feedback (
      id SERIAL PRIMARY KEY,
      nickname VARCHAR(32) NOT NULL DEFAULT '匿名设计师',
      platform VARCHAR(20) NOT NULL DEFAULT 'macOS',
      rating SMALLINT NOT NULL CHECK (rating >= 1 AND rating <= 5),
      content TEXT NOT NULL,
      ip_hash VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_figcn_feedback_created
    ON figcn_feedback (created_at DESC)
  `;
  tableReady = true;
}

function getIpHash(req) {
  const fwd = req.headers["x-forwarded-for"];
  const ip = Array.isArray(fwd) ? fwd[0] : (fwd || "").split(",")[0].trim() || "unknown";
  return crypto.createHash("sha256").update(`figcn:${ip}`).digest("hex").slice(0, 32);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    if (req.method === "GET") {
      return res.status(200).json({ configured: false, count: 0, avgRating: 0, items: [] });
    }
    return res.status(503).json({ error: "评价服务尚未配置数据库连接，请稍后再试" });
  }

  const sql = neon(dbUrl);

  try {
    await ensureTable(sql);

    if (req.method === "GET") {
      const [stats] = await sql`
        SELECT COUNT(*)::int AS count, COALESCE(ROUND(AVG(rating)::numeric, 1), 0)::float AS avg
        FROM figcn_feedback
      `;
      const items = await sql`
        SELECT id, nickname, platform, rating, content, created_at
        FROM figcn_feedback
        ORDER BY created_at DESC
        LIMIT 30
      `;
      return res.status(200).json({
        configured: true,
        count: stats?.count || 0,
        avgRating: stats?.avg || 0,
        items,
      });
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});

      // Honeypot anti-spam field
      if (body.website && String(body.website).trim() !== "") {
        return res.status(200).json({ ok: true });
      }

      const rating = Number(body.rating);
      const content = String(body.content || "").trim();
      const nickname = String(body.nickname || "").trim().slice(0, 24) || "匿名设计师";
      const rawPlatform = String(body.platform || "macOS").trim();
      const platform = ["macOS", "Windows", "网页版"].includes(rawPlatform) ? rawPlatform : "macOS";

      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ error: "请选择 1 到 5 星评分" });
      }
      if (content.length < 2 || content.length > 300) {
        return res.status(400).json({ error: "评价内容需在 2 到 300 字之间" });
      }

      const ipHash = getIpHash(req);
      const [recent] = await sql`
        SELECT COUNT(*)::int AS c
        FROM figcn_feedback
        WHERE ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour'
      `;
      if ((recent?.c || 0) >= 3) {
        return res.status(429).json({ error: "提交过于频繁，请 1 小时后再试" });
      }

      const [inserted] = await sql`
        INSERT INTO figcn_feedback (nickname, platform, rating, content, ip_hash)
        VALUES (${nickname}, ${platform}, ${rating}, ${content}, ${ipHash})
        RETURNING id, nickname, platform, rating, content, created_at
      `;

      const [stats] = await sql`
        SELECT COUNT(*)::int AS count, COALESCE(ROUND(AVG(rating)::numeric, 1), 0)::float AS avg
        FROM figcn_feedback
      `;

      return res.status(201).json({
        ok: true,
        item: inserted,
        count: stats?.count || 1,
        avgRating: stats?.avg || rating,
      });
    }

    return res.status(405).json({ error: "Method Not Allowed" });
  } catch (err) {
    console.error("feedback api error:", err);
    return res.status(500).json({ error: "服务暂时开小差，请稍后再试" });
  }
}
