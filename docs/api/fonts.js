import { neon } from "@neondatabase/serverless";
import { createHash, timingSafeEqual } from "node:crypto";
import {config as base,dictionaries} from "../lib/dictionaries.js";
import {publication} from "../lib/font-publication.js";
import { pinyin } from "pinyin-pro";

const hash = s => createHash("sha256").update(s).digest();

export function publicCatalog(rows,rules=base) {
  const builtin=new Set(Object.keys(rules.fonts.aliases).map(s=>s.toLowerCase()));
  const pending = rows.filter(row => !row.approved && !builtin.has(row.en.toLowerCase())).map(({id,en,zh,py}) => ({id,en,zh,py}));
  const {fonts} = rules;
  const approved = Object.entries(fonts.aliases).map(([en,zh]) => ({
    en, zh, py: fonts.pinyin[en] || ""
  }));
  return {pending, approved};
}

export default async function handler(req, res) {
  let rules=base, text, manifest, stale=true;
  try{({rules,text,manifest,stale}=await dictionaries())}catch{console.warn("Using bundled font fallback")}
  res.setHeader("X-FigCN-Revision",String(manifest?.version || 0));
  res.setHeader("X-FigCN-Stale",stale?"1":"0");
  const builtin=new Set(Object.keys(rules.fonts.aliases).map(s=>s.toLowerCase()));
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (req.method === "GET" && req.query.rules === "1") {
    res.setHeader("Cache-Control", stale ? "no-store" : "public, s-maxage=10");
    res.setHeader("Content-Type","application/json; charset=utf-8");
    return res.end(text || JSON.stringify(base));
  }
  res.setHeader("Cache-Control", "no-store");
  const fail = (code, error) => res.status(code).json({error});
  if (!url) return fail(503, "字体库未配置");
  if (req.method === "GET" && req.query.catalog === "1") {
    try {
      const sql = neon(url);
      return res.json(publicCatalog(await sql`SELECT id,en,zh,py,approved FROM figcn_fonts ORDER BY id DESC`,rules));
    } catch (error) {
      if (error.code === "42P01") return res.json(publicCatalog([],rules));
      return fail(503, "清单加载失败，请稍后重试");
    }
  }
  if (req.method !== "POST") return fail(405, "仅支持 POST");
  const { action, en, zh, id } = req.body || {};
  if (action !== "submit") {
    const secret = process.env.ADMIN_TOKEN;
    if (!secret || !timingSafeEqual(hash(secret), hash(String(req.headers["x-admin-token"] || ""))))
      return fail(403, "请先在社区登录管理员账号");
  } else if (typeof en !== "string" || typeof zh !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9 ._()+&'-]{0,99}$/.test(en) || !/[a-z]/i.test(en) ||
    !/^[\p{Script=Han}a-zA-Z0-9 ._()（）·&+-]{1,100}$/u.test(zh) || !/\p{Script=Han}/u.test(zh) ||
    en.trim() !== en || zh.trim() !== zh || Object.hasOwn(Object.prototype, en)) {
    return fail(400, "请检查英文字体家族名和中文名");
  }
  if (action === "dispatch") return res.json(await publication(true));
  try {
    const sql = neon(url);
    await sql`CREATE TABLE IF NOT EXISTS figcn_fonts (
      id SERIAL PRIMARY KEY, family TEXT UNIQUE NOT NULL, en TEXT NOT NULL, zh TEXT NOT NULL,
      py TEXT NOT NULL, approved BOOLEAN DEFAULT FALSE, source TEXT, created TIMESTAMPTZ DEFAULT NOW())`;
    if (action === "publication") {
      const rows = await sql`SELECT en,zh FROM figcn_fonts WHERE approved ORDER BY id DESC`;
      const waiting = text && !stale ? rows.filter(row=>!builtin.has(row.en.toLowerCase())) : null;
      return res.json({...await publication(),waiting});
    }
    if (action === "list") return res.json(await sql`SELECT id,en,zh,py FROM figcn_fonts WHERE NOT approved ORDER BY id LIMIT 100`);
    if (action === "approve" || action === "reject") {
      if (!Number.isSafeInteger(id)) return fail(400, "无效编号");
      const rows = action === "approve"
        ? await sql`UPDATE figcn_fonts SET approved=true WHERE id=${id} AND NOT approved RETURNING id`
        : await sql`DELETE FROM figcn_fonts WHERE id=${id} AND NOT approved RETURNING id`;
      if (!rows.length) return fail(409, "该条目已处理");
      // Watcher dispatches through its own GitHub CLI. Only the web UI opts in.
      if (action === "approve" && req.body.dispatch === true)
        return res.json({ok:true,...await publication(true)});
      return res.json({ok:true});
    }
    if (action !== "submit") return fail(400, "无效操作");
    const key = en.toLowerCase();
    if (builtin.has(key)) return res.json({message:"已收录"});
    const source = hash((req.headers["x-forwarded-for"] || "unknown").split(",")[0]).toString("hex");
    const [rate] = await sql`SELECT count(*) AS n FROM figcn_fonts WHERE source=${source} AND created > now() - interval '1 hour'`;
    if (+rate.n >= 30) return fail(429, "提交过多，请稍后再试");
    const opts = {toneType:"none", nonZh:"consecutive"};
    const py = ["pinyin","first"].map(pattern => pinyin(zh,{...opts,pattern}).replace(/\s/g,"").toLowerCase()).join(" ");
    const rows = await sql`INSERT INTO figcn_fonts(family,en,zh,py,source)
      VALUES (${key},${en},${zh},${py},${source}) ON CONFLICT DO NOTHING RETURNING id`;
    if (rows.length) return res.json({message:"提交成功，等待审核"});
    const [existing] = await sql`SELECT approved FROM figcn_fonts WHERE family=${key}`;
    return res.json({message:existing?.approved ? "已审核，等待 GitHub 发布" : "已有提交，等待审核"});
  } catch {
    return fail(503, "字体库暂时不可用，请稍后重试");
  }
}
