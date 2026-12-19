import crypto from "node:crypto";
import { neon } from "@neondatabase/serverless";

let tableReady = false;

async function ensureTables(sql) {
  if (tableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_feedback (
      id SERIAL PRIMARY KEY,
      nickname VARCHAR(32) NOT NULL DEFAULT '匿名设计师',
      platform VARCHAR(20) NOT NULL DEFAULT 'macOS',
      category VARCHAR(20) NOT NULL DEFAULT 'review',
      rating SMALLINT NOT NULL DEFAULT 5 CHECK (rating >= 1 AND rating <= 5),
      content TEXT NOT NULL,
      likes INT NOT NULL DEFAULT 0,
      ip_hash VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS category VARCHAR(20) NOT NULL DEFAULT 'review'`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS likes INT NOT NULL DEFAULT 0`;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_replies (
      id SERIAL PRIMARY KEY,
      post_id INT NOT NULL REFERENCES figcn_feedback(id) ON DELETE CASCADE,
      nickname VARCHAR(32) NOT NULL DEFAULT '匿名设计师',
      content TEXT NOT NULL,
      ip_hash VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_figcn_feedback_created ON figcn_feedback (created_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_figcn_replies_post ON figcn_replies (post_id, created_at ASC)`;
  tableReady = true;
}

function getIpHash(req) {
  const fwd = req.headers["x-forwarded-for"];
  const ip = Array.isArray(fwd) ? fwd[0] : (fwd || "").split(",")[0].trim() || "unknown";
  return crypto.createHash("sha256").update(`figcn:${ip}`).digest("hex").slice(0, 32);
}

const VALID_CATEGORIES = ["review", "bug", "feature", "help", "chat"];
const VALID_PLATFORMS = ["macOS", "Windows", "网页版"];

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    if (req.method === "GET") {
      return res.status(200).json({ configured: false, count: 0, avgRating: 0, items: [] });
    }
    return res.status(503).json({ error: "论坛尚未配置数据库连接，请稍后再试" });
  }

  const sql = neon(dbUrl);

  try {
    await ensureTables(sql);

    if (req.method === "GET") {
      const cat = String(req.query?.category || "all");
      const [stats] = await sql`
        SELECT
          COUNT(*)::int AS count,
          COALESCE(ROUND(AVG(CASE WHEN category = 'review' THEN rating END)::numeric, 1), 0)::float AS avg
        FROM figcn_feedback
      `;

      const posts = VALID_CATEGORIES.includes(cat)
        ? await sql`
            SELECT id, nickname, platform, category, rating, content, likes, created_at
            FROM figcn_feedback
            WHERE category = ${cat}
            ORDER BY created_at DESC
            LIMIT 50
          `
        : await sql`
            SELECT id, nickname, platform, category, rating, content, likes, created_at
            FROM figcn_feedback
            ORDER BY created_at DESC
            LIMIT 50
          `;

      let repliesByPost = {};
      if (posts.length > 0) {
        const ids = posts.map((p) => p.id);
        const replies = await sql`
          SELECT id, post_id, nickname, content, created_at
          FROM figcn_replies
          WHERE post_id = ANY(${ids})
          ORDER BY created_at ASC
        `;
        for (const r of replies) {
          if (!repliesByPost[r.post_id]) repliesByPost[r.post_id] = [];
          repliesByPost[r.post_id].push(r);
        }
      }

      const items = posts.map((p) => ({ ...p, replies: repliesByPost[p.id] || [] }));
      return res.status(200).json({
        configured: true,
        count: stats?.count || 0,
        avgRating: stats?.avg || 0,
        items,
      });
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      if (body.website && String(body.website).trim() !== "") {
        return res.status(200).json({ ok: true });
      }

      const action = String(body.action || "post");
      const ipHash = getIpHash(req);

      // Action 1: Like a post
      if (action === "like") {
        const postId = Number(body.postId);
        if (!Number.isInteger(postId) || postId <= 0) {
          return res.status(400).json({ error: "无效的帖子 ID" });
        }
        const [updated] = await sql`
          UPDATE figcn_feedback SET likes = likes + 1 WHERE id = ${postId} RETURNING id, likes
        `;
        if (!updated) return res.status(404).json({ error: "帖子不存在" });
        return res.status(200).json({ ok: true, id: updated.id, likes: updated.likes });
      }

      // Action 2: Reply to a post
      if (action === "reply") {
        const postId = Number(body.postId);
        const nickname = String(body.nickname || "").trim().slice(0, 24) || "热心网友";
        const content = String(body.content || "").trim();
        if (!Number.isInteger(postId) || postId <= 0) {
          return res.status(400).json({ error: "无效的帖子 ID" });
        }
        if (content.length < 2 || content.length > 300) {
          return res.status(400).json({ error: "回复内容需在 2 到 300 字之间" });
        }
        const [recentR] = await sql`
          SELECT COUNT(*)::int AS c FROM figcn_replies
          WHERE ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour'
        `;
        if ((recentR?.c || 0) >= 8) {
          return res.status(429).json({ error: "回复过于频繁，请稍后再试" });
        }
        const [reply] = await sql`
          INSERT INTO figcn_replies (post_id, nickname, content, ip_hash)
          VALUES (${postId}, ${nickname}, ${content}, ${ipHash})
          RETURNING id, post_id, nickname, content, created_at
        `;
        return res.status(201).json({ ok: true, reply });
      }

      // Action 3: Create a new post
      const category = VALID_CATEGORIES.includes(body.category) ? body.category : "review";
      const rating = category === "review" ? Number(body.rating) : 5;
      const content = String(body.content || "").trim();
      const nickname = String(body.nickname || "").trim().slice(0, 24) || "匿名设计师";
      const platform = VALID_PLATFORMS.includes(body.platform) ? body.platform : "macOS";

      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ error: "请选择 1 到 5 星评分" });
      }
      if (content.length < 2 || content.length > 1000) {
        return res.status(400).json({ error: "帖子内容需在 2 到 1000 字之间" });
      }

      const [recent] = await sql`
        SELECT COUNT(*)::int AS c
        FROM figcn_feedback
        WHERE ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour'
      `;
      if ((recent?.c || 0) >= 5) {
        return res.status(429).json({ error: "发帖过于频繁，请 1 小时后再试" });
      }

      const [inserted] = await sql`
        INSERT INTO figcn_feedback (nickname, platform, category, rating, content, ip_hash)
        VALUES (${nickname}, ${platform}, ${category}, ${rating}, ${content}, ${ipHash})
        RETURNING id, nickname, platform, category, rating, content, likes, created_at
      `;

      const [stats] = await sql`
        SELECT
          COUNT(*)::int AS count,
          COALESCE(ROUND(AVG(CASE WHEN category = 'review' THEN rating END)::numeric, 1), 0)::float AS avg
        FROM figcn_feedback
      `;

      return res.status(201).json({
        ok: true,
        item: { ...inserted, replies: [] },
        count: stats?.count || 1,
        avgRating: stats?.avg || 5,
      });
    }

    return res.status(405).json({ error: "Method Not Allowed" });
  } catch (err) {
    console.error("community api error:", err);
    return res.status(500).json({ error: "服务暂时开小差，请稍后再试" });
  }
}
