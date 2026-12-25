import { neon } from "@neondatabase/serverless";

let tablesReady = false;

const ALLOWED_EVENTS = new Set([
  "pv",
  "dl_mac",
  "dl_win",
  "open_wechat",
  "click_community",
  "click_star",
]);

const BOT_UA_RE = /bot|spider|crawl|slurp|headless|curl|wget|python-requests|go-http-client|lighthouse|pagespeed|uptime|monitor/i;

function getChinaDateStr(date = new Date()) {
  const cn = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return cn.toISOString().slice(0, 10);
}

function classifyReferrer(rawRef) {
  const s = String(rawRef || "").trim();
  if (!s) return "direct";
  let host = "";
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch {
    return "direct";
  }
  if (!host || host.includes("rainforest.org.cn") || host === "localhost" || host === "127.0.0.1") {
    return "direct";
  }
  if (host === "chatgpt.com" || host.endsWith(".chatgpt.com") || host === "chat.openai.com" || host.endsWith(".chat.openai.com")) return "chatgpt";
  if (host === "deepseek.com" || host.endsWith(".deepseek.com")) return "deepseek";
  if (host === "doubao.com" || host.endsWith(".doubao.com")) return "doubao";
  if (host === "kimi.com" || host.endsWith(".kimi.com") || host === "kimi.moonshot.cn" || host.endsWith(".kimi.moonshot.cn")) return "kimi";
  if (host === "yuanbao.tencent.com" || host.endsWith(".yuanbao.tencent.com")) return "yuanbao";
  if (host === "qianwen.com" || host.endsWith(".qianwen.com") || host === "tongyi.aliyun.com" || host.endsWith(".tongyi.aliyun.com") || host === "qwen.ai" || host.endsWith(".qwen.ai")) return "qwen";
  if (host === "perplexity.ai" || host.endsWith(".perplexity.ai")) return "perplexity";
  if (host === "gemini.google.com" || host.endsWith(".gemini.google.com")) return "gemini";
  if (host === "claude.ai" || host.endsWith(".claude.ai")) return "claude";
  if (host.includes("github.com") || host.includes("github.io")) return "github";
  if (host.includes("sspai.com")) return "sspai";
  if (host.includes("zhihu.com")) return "zhihu";
  if (host.includes("juejin.cn")) return "juejin";
  if (host.includes("csdn.net")) return "csdn";
  if (host.includes("xiaohongshu.com") || host.includes("xhslink.com")) return "xhs";
  if (host.includes("uisdc.com")) return "uisdc";
  if (host.includes("v2ex.com")) return "v2ex";
  if (host.includes("google.")) return "google";
  if (host.includes("bing.com")) return "bing";
  if (host.includes("baidu.com")) return "baidu";
  if (host.includes("weixin.qq.com") || host.includes("wechat")) return "wechat";
  return "other";
}

async function ensureTables(sql) {
  if (tablesReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_site_events (
      day DATE NOT NULL,
      event VARCHAR(32) NOT NULL,
      count INT NOT NULL DEFAULT 0,
      PRIMARY KEY (day, event)
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS figcn_site_referrers (
      day DATE NOT NULL,
      source VARCHAR(32) NOT NULL,
      count INT NOT NULL DEFAULT 0,
      PRIMARY KEY (day, source)
    )
  `;
  tablesReady = true;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const ua = String(req.headers["user-agent"] || "");
  if (!ua || BOT_UA_RE.test(ua)) {
    return res.status(204).end();
  }

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(200).json({ ok: false });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const event = String(body.event || "").trim();
    if (!ALLOWED_EVENTS.has(event)) {
      return res.status(400).json({ error: "Invalid event" });
    }

    const sql = neon(dbUrl);
    await ensureTables(sql);

    const today = getChinaDateStr();

    await sql`
      INSERT INTO figcn_site_events (day, event, count)
      VALUES (${today}::date, ${event}, 1)
      ON CONFLICT (day, event) DO UPDATE SET count = figcn_site_events.count + 1
    `;

    if (event === "pv") {
      const source = classifyReferrer(body.referrer);
      await sql`
        INSERT INTO figcn_site_referrers (day, source, count)
        VALUES (${today}::date, ${source}, 1)
        ON CONFLICT (day, source) DO UPDATE SET count = figcn_site_referrers.count + 1
      `;
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("track api error:", err);
    return res.status(200).json({ ok: false });
  }
}
