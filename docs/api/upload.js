import crypto from "node:crypto";
import { neon } from "@neondatabase/serverless";

let imgTableReady = false;

async function ensureImageTable(sql) {
  if (imgTableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_images (
      id VARCHAR(32) PRIMARY KEY,
      mime VARCHAR(40) NOT NULL,
      data BYTEA NOT NULL,
      size INT NOT NULL,
      ip_hash VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_figcn_images_ip_time ON figcn_images (ip_hash, created_at DESC)`;
  imgTableReady = true;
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

const ALLOWED_MIMES = new Set(["image/webp", "image/jpeg", "image/png", "image/gif"]);
const MAX_BYTES = 900 * 1024; // 900 KB after client compression

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(503).json({ error: "图片存储服务尚未配置" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const dataUrl = String(body.dataUrl || "").trim();
    const match = /^data:(image\/(?:webp|jpeg|png|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      return res.status(400).json({ error: "仅支持 WebP / JPG / PNG / GIF 图片格式" });
    }

    const mime = match[1].toLowerCase();
    if (!ALLOWED_MIMES.has(mime)) {
      return res.status(400).json({ error: "不支持的图片格式" });
    }

    const buf = Buffer.from(match[2], "base64");
    if (buf.length < 32) {
      return res.status(400).json({ error: "图片内容无效" });
    }
    if (buf.length > MAX_BYTES) {
      return res.status(413).json({ error: "压缩后图片仍超过 900KB，请裁剪后再试" });
    }

    const sql = neon(dbUrl);
    await ensureImageTable(sql);

    const isAdmin = checkAdmin(req);
    const ipHash = getIpHash(req);

    if (!isAdmin) {
      const [recent] = await sql`
        SELECT COUNT(*)::int AS c FROM figcn_images
        WHERE ip_hash = ${ipHash} AND created_at > NOW() - INTERVAL '1 hour'
      `;
      if ((recent?.c || 0) >= 15) {
        return res.status(429).json({ error: "上传图片过于频繁，请稍后再试" });
      }
    }

    // Content-addressed ID deduplicates identical uploads automatically
    const id = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 20);

    await sql`
      INSERT INTO figcn_images (id, mime, data, size, ip_hash)
      VALUES (${id}, ${mime}, ${buf}, ${buf.length}, ${ipHash})
      ON CONFLICT (id) DO NOTHING
    `;

    return res.status(201).json({
      ok: true,
      id,
      url: `/img/${id}`,
      size: buf.length,
    });
  } catch (err) {
    console.error("upload api error:", err);
    return res.status(500).json({ error: "图片上传失败，请稍后再试" });
  }
}
