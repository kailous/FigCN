import { neon } from "@neondatabase/serverless";

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).end();
  }

  const id = String(req.query?.id || "").trim();
  if (!/^[a-f0-9]{12,32}$/i.test(id)) {
    return res.status(404).end();
  }

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(503).end();
  }

  try {
    const sql = neon(dbUrl);
    const [row] = await sql`
      SELECT mime, data FROM figcn_images WHERE id = ${id} LIMIT 1
    `;
    if (!row || !row.data) {
      res.setHeader("Cache-Control", "public, s-maxage=60");
      return res.status(404).end();
    }

    const buf = Buffer.isBuffer(row.data)
      ? row.data
      : row.data instanceof Uint8Array
        ? Buffer.from(row.data)
        : typeof row.data === "string" && row.data.startsWith("\\x")
          ? Buffer.from(row.data.slice(2), "hex")
          : Buffer.from(row.data);

    res.setHeader("Content-Type", row.mime || "image/webp");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Length", String(buf.length));
    if (req.method === "HEAD") return res.status(200).end();
    return res.status(200).send(buf);
  } catch (err) {
    console.error("img serve error:", err);
    return res.status(500).end();
  }
}
