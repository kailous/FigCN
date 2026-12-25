import { rewrite, next, waitUntil } from "@vercel/functions";
import { neon } from "@neondatabase/serverless";

export const config = { matcher: "/enhance-rules.json" };

async function countPull(url) {
  const sql = neon(url);
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const increment = () => sql`
    INSERT INTO figcn_rule_pulls (day, pulls) VALUES (${day}, 1)
    ON CONFLICT (day) DO UPDATE SET pulls = figcn_rule_pulls.pulls + 1
  `;
  try {
    await increment();
  } catch (error) {
    if (error.code !== "42P01") throw error;
    // Bootstrap on the first pull, without running DDL on every cold start.
    try {
      await sql`CREATE TABLE IF NOT EXISTS figcn_rule_pulls (
        day date PRIMARY KEY, pulls bigint NOT NULL
      )`;
    } catch (ddlError) {
      if (ddlError.code !== "23505") throw ddlError;
    }
    await increment();
  }
}

export default function middleware(request) {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (url && request.method === "GET" &&
      new URL(request.url).pathname === "/enhance-rules.json" &&
      /^FigCN-Core\/[\d.]+$/.test(request.headers.get("user-agent") || "")) {
    waitUntil(countPull(url).catch(() => console.warn("Rule pull count failed")));
  }
  if (url && request.method === "GET") return rewrite(new URL("/api/fonts?rules=1", request.url));
  return next();
}
