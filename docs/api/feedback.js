import crypto from "node:crypto";
import { neon } from "@neondatabase/serverless";

let tableReady = false;

async function ensureTables(sql) {
  if (tableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_feedback (
      id SERIAL PRIMARY KEY,
      title VARCHAR(120) NOT NULL DEFAULT '',
      nickname VARCHAR(32) NOT NULL DEFAULT '匿名设计师',
      platform VARCHAR(20) NOT NULL DEFAULT 'macOS',
      category VARCHAR(20) NOT NULL DEFAULT 'review',
      rating SMALLINT NOT NULL DEFAULT 5 CHECK (rating >= 1 AND rating <= 5),
      content TEXT NOT NULL,
      likes INT NOT NULL DEFAULT 0,
      views INT NOT NULL DEFAULT 0,
      pinned BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      is_admin BOOLEAN NOT NULL DEFAULT FALSE,
      ip_hash VARCHAR(64) NOT NULL DEFAULT '',
      last_reply_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  // Safe idempotent migrations for existing tables
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS title VARCHAR(120) NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS category VARCHAR(20) NOT NULL DEFAULT 'review'`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS likes INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS views INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'open'`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS last_reply_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
  await sql`ALTER TABLE figcn_feedback ADD COLUMN IF NOT EXISTS cover_image TEXT NOT NULL DEFAULT ''`;

  await sql`
    CREATE TABLE IF NOT EXISTS figcn_replies (
      id SERIAL PRIMARY KEY,
      post_id INT NOT NULL REFERENCES figcn_feedback(id) ON DELETE CASCADE,
      nickname VARCHAR(32) NOT NULL DEFAULT '热心网友',
      reply_to VARCHAR(32) NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      is_admin BOOLEAN NOT NULL DEFAULT FALSE,
      ip_hash VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE figcn_replies ADD COLUMN IF NOT EXISTS reply_to VARCHAR(32) NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE figcn_replies ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE`;

  await sql`CREATE INDEX IF NOT EXISTS idx_figcn_feedback_active ON figcn_feedback (pinned DESC, last_reply_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_figcn_replies_post ON figcn_replies (post_id, created_at ASC)`;
  tableReady = true;
}

function getIpHash(req) {
  const fwd = req.headers["x-forwarded-for"];
  const ip = Array.isArray(fwd) ? fwd[0] : (fwd || "").split(",")[0].trim() || "unknown";
  return crypto.createHash("sha256").update(`figcn:${ip}`).digest("hex").slice(0, 32);
}

function checkAdmin(req) {
  const secret = process.env.ADMIN_TOKEN;
  if (!secret) return false;
  const provided = String(req.headers["x-admin-token"] || "").trim();
  if (!provided || provided.length !== secret.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(secret));
}

const VALID_CATEGORIES = ["review", "bug", "feature", "help", "news", "chat"];
const VALID_PLATFORMS = ["macOS", "Windows", "网页版"];
const VALID_STATUSES = ["open", "resolved", "planned", "announcement"];

const SPAM_REGEX = /(?:博彩|赌博|下注|六合彩|时时彩|色情|约炮|代开发票|刷单|兼职日结|网赚|加微[信]?|vx[:：\s]*[a-z0-9_-]{4,}|t\.me\/|telegram|casino|viagra|porn|crypto\s*signal)/i;

function sanitizeCoverImage(raw) {
  const s = String(raw || "").trim().slice(0, 500);
  if (!s) return "";
  if (/^https:\/\/[^\s"'<>]+$/i.test(s) || /^\/[a-zA-Z0-9._/-]+$/.test(s)) return s;
  return "";
}

function detectSpam(text) {
  const s = String(text || "");
  if (SPAM_REGEX.test(s)) return "内容包含疑似广告或违规关键词，无法发布";
  const urls = s.match(/https?:\/\/[^\s]+/gi) || [];
  if (urls.length > 2) return "单条内容最多包含 2 个外部链接，请精简后再发布";
  return null;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    if (req.method === "GET") {
      return res.status(200).json({ configured: false, count: 0, avgRating: 0, catCounts: {}, items: [] });
    }
    return res.status(503).json({ error: "论坛尚未配置数据库连接，请稍后再试" });
  }

  return handleFeedback(req, res, neon(dbUrl));
}

export async function handleFeedback(req, res, sql) {

  try {
    await ensureTables(sql);

    if (req.method === "GET") {
      const postId = Number(req.query?.id || 0);

      // Single post detail view (increments views)
      if (Number.isInteger(postId) && postId > 0) {
        const [post] = await sql`
          UPDATE figcn_feedback
          SET views = views + 1
          WHERE id = ${postId}
          RETURNING id, title, nickname, platform, category, rating, content, cover_image, likes, views, pinned, status, is_admin, last_reply_at, created_at
        `;
        if (!post) return res.status(404).json({ error: "帖子不存在或已被删除" });
        const replies = await sql`
          SELECT id, post_id, nickname, reply_to, content, is_admin, created_at
          FROM figcn_replies
          WHERE post_id = ${postId}
          ORDER BY created_at ASC
        `;
        return res.status(200).json({ configured: true, post: { ...post, replies } });
      }

      // Forum list view with category filter, search, sort, pagination
      const cat = String(req.query?.category || "all");
      const q = String(req.query?.q || "").trim().slice(0, 60);
      const sort = String(req.query?.sort || "active");
      const page = Math.max(1, Number(req.query?.page || 1) || 1);
      const limit = 20;
      const offset = (page - 1) * limit;

      const [stats] = await sql`
        SELECT
          COUNT(*)::int AS count,
          COALESCE(ROUND(AVG(CASE WHEN category = 'review' THEN rating END)::numeric, 1), 0)::float AS avg
        FROM figcn_feedback
      `;
      const catRows = await sql`
        SELECT category, COUNT(*)::int AS c FROM figcn_feedback GROUP BY category
      `;
      const catCounts = { all: stats?.count || 0 };
      for (const r of catRows) catCounts[r.category] = r.c;

      const hasCat = VALID_CATEGORIES.includes(cat);
      const likePattern = q ? `%${q}%` : "";

      let posts;
      if (sort === "likes") {
        posts = await sql`
          SELECT f.id, f.title, f.nickname, f.platform, f.category, f.rating, f.content, f.cover_image,
                 f.likes, f.views, f.pinned, f.status, f.is_admin, f.last_reply_at, f.created_at,
                 (SELECT COUNT(*)::int FROM figcn_replies r WHERE r.post_id = f.id) AS reply_count
          FROM figcn_feedback f
          WHERE (${!hasCat} OR f.category = ${cat})
            AND (${!q} OR f.title ILIKE ${likePattern} OR f.content ILIKE ${likePattern} OR f.nickname ILIKE ${likePattern})
          ORDER BY f.pinned DESC, f.likes DESC, f.created_at DESC
          LIMIT ${limit + 1} OFFSET ${offset}
        `;
      } else if (sort === "newest") {
        posts = await sql`
          SELECT f.id, f.title, f.nickname, f.platform, f.category, f.rating, f.content, f.cover_image,
                 f.likes, f.views, f.pinned, f.status, f.is_admin, f.last_reply_at, f.created_at,
                 (SELECT COUNT(*)::int FROM figcn_replies r WHERE r.post_id = f.id) AS reply_count
          FROM figcn_feedback f
          WHERE (${!hasCat} OR f.category = ${cat})
            AND (${!q} OR f.title ILIKE ${likePattern} OR f.content ILIKE ${likePattern} OR f.nickname ILIKE ${likePattern})
          ORDER BY f.pinned DESC, f.created_at DESC
          LIMIT ${limit + 1} OFFSET ${offset}
        `;
      } else {
        posts = await sql`
          SELECT f.id, f.title, f.nickname, f.platform, f.category, f.rating, f.content, f.cover_image,
                 f.likes, f.views, f.pinned, f.status, f.is_admin, f.last_reply_at, f.created_at,
                 (SELECT COUNT(*)::int FROM figcn_replies r WHERE r.post_id = f.id) AS reply_count
          FROM figcn_feedback f
          WHERE (${!hasCat} OR f.category = ${cat})
            AND (${!q} OR f.title ILIKE ${likePattern} OR f.content ILIKE ${likePattern} OR f.nickname ILIKE ${likePattern})
          ORDER BY f.pinned DESC, f.last_reply_at DESC, f.created_at DESC
          LIMIT ${limit + 1} OFFSET ${offset}
        `;
      }

      const hasMore = posts.length > limit;
      const items = hasMore ? posts.slice(0, limit) : posts;

      return res.status(200).json({
        configured: true,
        count: stats?.count || 0,
        avgRating: stats?.avg || 0,
        catCounts,
        hasMore,
        page,
        items,
      });
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      if (body.website && String(body.website).trim() !== "") {
        return res.status(200).json({ ok: true });
      }

      const action = String(body.action || "post");
      const isAdmin = checkAdmin(req);
      const ipHash = getIpHash(req);

      // Admin verify check
      if (action === "admin_verify") {
        if (!process.env.ADMIN_TOKEN) {
          return res.status(400).json({ error: "尚未在 Vercel 环境变量中设置 ADMIN_TOKEN" });
        }
        return isAdmin
          ? res.status(200).json({ ok: true, isAdmin: true })
          : res.status(401).json({ error: "管理员口令不正确" });
      }

      // Admin moderation actions
      if (action === "admin_pin" || action === "admin_status" || action === "admin_cover" || action === "admin_category" || action === "admin_edit_post" || action === "admin_delete_post" || action === "admin_delete_reply") {
        if (!isAdmin) return res.status(403).json({ error: "需要管理员权限" });

        if (action === "admin_edit_post") {
          const postId = Number(body.postId);
          const nextContent = String(body.content || "").trim();
          const nextTitle = body.title !== undefined ? String(body.title || "").trim().slice(0, 80) : null;
          if (!Number.isInteger(postId) || postId <= 0) return res.status(400).json({ error: "无效的帖子 ID" });
          if (nextContent.length < 2 || nextContent.length > 1500) return res.status(400).json({ error: "帖子内容需在 2 到 1500 字之间" });
          const [u] = nextTitle !== null
            ? await sql`UPDATE figcn_feedback SET title = ${nextTitle}, content = ${nextContent} WHERE id = ${postId} RETURNING id, title`
            : await sql`UPDATE figcn_feedback SET content = ${nextContent} WHERE id = ${postId} RETURNING id, title`;
          return res.status(200).json({ ok: true, post: u });
        }

        if (action === "admin_category") {
          const postId = Number(body.postId);
          const category = VALID_CATEGORIES.includes(body.category) ? body.category : "chat";
          const [u] = await sql`UPDATE figcn_feedback SET category = ${category} WHERE id = ${postId} RETURNING id, category`;
          return res.status(200).json({ ok: true, post: u });
        }

        if (action === "admin_cover") {
          const postId = Number(body.postId);
          const coverImage = sanitizeCoverImage(body.coverImage);
          const [u] = await sql`UPDATE figcn_feedback SET cover_image = ${coverImage} WHERE id = ${postId} RETURNING id, cover_image`;
          return res.status(200).json({ ok: true, post: u });
        }

        if (action === "admin_pin") {
          const postId = Number(body.postId);
          const pinned = Boolean(body.pinned);
          const [u] = await sql`UPDATE figcn_feedback SET pinned = ${pinned} WHERE id = ${postId} RETURNING id, pinned`;
          return res.status(200).json({ ok: true, post: u });
        }
        if (action === "admin_status") {
          const postId = Number(body.postId);
          const status = VALID_STATUSES.includes(body.status) ? body.status : "open";
          const [u] = await sql`UPDATE figcn_feedback SET status = ${status} WHERE id = ${postId} RETURNING id, status`;
          return res.status(200).json({ ok: true, post: u });
        }
        if (action === "admin_delete_post") {
          const postId = Number(body.postId);
          await sql`DELETE FROM figcn_feedback WHERE id = ${postId}`;
          return res.status(200).json({ ok: true, deletedId: postId });
        }
        if (action === "admin_delete_reply") {
          const replyId = Number(body.replyId);
          await sql`DELETE FROM figcn_replies WHERE id = ${replyId}`;
          return res.status(200).json({ ok: true, deletedReplyId: replyId });
        }
      }

      // Like a post
      if (action === "like") {
        const postId = Number(body.postId);
        if (!Number.isInteger(postId) || postId <= 0) return res.status(400).json({ error: "无效的帖子 ID" });
        const [updated] = await sql`
          UPDATE figcn_feedback SET likes = likes + 1 WHERE id = ${postId} RETURNING id, likes
        `;
        if (!updated) return res.status(404).json({ error: "帖子不存在" });
        return res.status(200).json({ ok: true, id: updated.id, likes: updated.likes });
      }

      // Reply to a post
      if (action === "reply") {
        const postId = Number(body.postId);
        const nickname = String(body.nickname || "").trim().slice(0, 24) || (isAdmin ? "kailous" : "热心网友");
        const replyTo = String(body.replyTo || "").trim().slice(0, 24);
        const content = String(body.content || "").trim();
        if (!Number.isInteger(postId) || postId <= 0) return res.status(400).json({ error: "无效的帖子 ID" });
        if (content.length < 2 || content.length > 500) return res.status(400).json({ error: "回复内容需在 2 到 500 字之间" });

        if (!isAdmin) {
          const spamErr = detectSpam(`${nickname} ${content}`);
          if (spamErr) return res.status(400).json({ error: spamErr });

          const [recentR] = await sql`
            SELECT COUNT(*)::int AS c FROM figcn_replies
            WHERE ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour'
          `;
          if ((recentR?.c || 0) >= 12) return res.status(429).json({ error: "回复过于频繁，请稍后再试" });

          const [dupR] = await sql`
            SELECT id FROM figcn_replies
            WHERE post_id = ${postId} AND ip_hash = ${ipHash} AND content = ${content} AND created_at > NOW() - INTERVAL '10 minutes'
            LIMIT 1
          `;
          if (dupR) return res.status(409).json({ error: "请勿重复提交相同内容" });
        }

        const [reply] = await sql`
          WITH touched AS (
            UPDATE figcn_feedback SET last_reply_at = NOW() WHERE id = ${postId}
            RETURNING id
          )
          INSERT INTO figcn_replies (post_id, nickname, reply_to, content, is_admin, ip_hash)
          SELECT id, ${nickname}, ${replyTo}, ${content}, ${isAdmin}, ${ipHash} FROM touched
          RETURNING id, post_id, nickname, reply_to, content, is_admin, created_at
        `;
        if (!reply) return res.status(404).json({ error: "帖子不存在或已被删除" });
        return res.status(201).json({ ok: true, reply });
      }

      // Create a new thread
      const category = VALID_CATEGORIES.includes(body.category) ? body.category : "review";
      const rating = category === "review" ? Number(body.rating) : 5;
      const title = String(body.title || "").trim().slice(0, 80);
      const content = String(body.content || "").trim();
      const nickname = String(body.nickname || "").trim().slice(0, 24) || (isAdmin ? "kailous" : "匿名设计师");
      const platform = VALID_PLATFORMS.includes(body.platform) ? body.platform : "macOS";
      const coverImage = sanitizeCoverImage(body.coverImage);

      if (title.length < 2 || title.length > 80) return res.status(400).json({ error: "请输入 2 到 80 字的帖子标题" });
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: "请选择 1 到 5 星评分" });
      if (content.length < 2 || content.length > 1500) return res.status(400).json({ error: "帖子内容需在 2 到 1500 字之间" });

      if (!isAdmin) {
        const spamErr = detectSpam(`${title} ${nickname} ${content}`);
        if (spamErr) return res.status(400).json({ error: spamErr });

        const [recent] = await sql`
          SELECT COUNT(*)::int AS c FROM figcn_feedback
          WHERE ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour'
        `;
        if ((recent?.c || 0) >= 5) return res.status(429).json({ error: "发帖过于频繁，请 1 小时后再试" });

        const [dupP] = await sql`
          SELECT id FROM figcn_feedback
          WHERE ip_hash = ${ipHash} AND title = ${title} AND content = ${content} AND created_at > NOW() - INTERVAL '10 minutes'
          LIMIT 1
        `;
        if (dupP) return res.status(409).json({ error: "请勿重复发布相同帖子" });
      }

      const [inserted] = await sql`
        INSERT INTO figcn_feedback (title, nickname, platform, category, rating, content, cover_image, is_admin, ip_hash)
        VALUES (${title}, ${nickname}, ${platform}, ${category}, ${rating}, ${content}, ${coverImage}, ${isAdmin}, ${ipHash})
        RETURNING id, title, nickname, platform, category, rating, content, cover_image, likes, views, pinned, status, is_admin, last_reply_at, created_at
      `;

      return res.status(201).json({
        ok: true,
        item: { ...inserted, reply_count: 0 },
      });
    }

    return res.status(405).json({ error: "Method Not Allowed" });
  } catch (err) {
    console.error("community api error:", err);
    return res.status(500).json({ error: "服务暂时开小差，请稍后再试" });
  }
}
