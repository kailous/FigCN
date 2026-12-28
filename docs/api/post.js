import { neon } from "@neondatabase/serverless";

const SITE = "https://figcn.rainforest.org.cn";

const CAT_LABELS = {
  news: "官方动态",
  bug: "Bug 反馈",
  feature: "功能建议",
  help: "问题求助",
  review: "使用评价",
  chat: "经验交流",
};

const STATUS_LABELS = {
  resolved: "已解决",
  planned: "已采纳",
  announcement: "官方公告",
};

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escJsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function renderInlineMd(raw) {
  let s = escHtml(raw);
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(`<code>${c}</code>`);
    return `\u0000CODE${codes.length - 1}\u0000`;
  });
  s = s.replace(/!\[([^\]]*)\]\(((?:https:\/\/|\/img\/)[^\s"'<>)]+)\)/g, (_, alt, url) =>
    `<figure class="ssr-inline-img"><img src="${url}" alt="${alt || "帖子插图"}" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></figure>`
  );
  s = s.replace(/\[([^\]]+)\]\((https:\/\/[^\s"'<>)]+)\)/g, (_, label, url) =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`
  );
  s = s.replace(/(^|[\s(>：:])(https:\/\/[^\s<)"']+)/g, (_, pre, url) =>
    `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>`
  );
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)] || "");
  return s;
}

function renderSsrBody(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i += 1; continue; }

    if (trimmed.startsWith("```")) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(escHtml(lines[i]));
        i += 1;
      }
      i += 1;
      out.push(`<pre><code>${codeLines.join("\n")}</code></pre>`);
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) { out.push("<hr />"); i += 1; continue; }

    const hm = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (hm) {
      const lvl = hm[1].length <= 2 ? "h2" : "h3";
      out.push(`<${lvl}>${renderInlineMd(hm[2])}</${lvl}>`);
      i += 1;
      continue;
    }
    if (/^[一二三四五六七八九十]+、.{2,50}$/.test(trimmed)) {
      out.push(`<h2>${renderInlineMd(trimmed)}</h2>`);
      i += 1;
      continue;
    }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[i + 1].trim())
    ) {
      const splitRow = (r) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      const ths = headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join("");
      const trs = rows
        .map((cols) => `<tr>${headers.map((_, idx) => `<td>${renderInlineMd(cols[idx] || "")}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<div class="ssr-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
      continue;
    }

    if (trimmed.startsWith(">")) {
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(renderInlineMd(lines[i].trim().replace(/^>\s?/, "")));
        i += 1;
      }
      out.push(`<blockquote>${qLines.join("<br />")}</blockquote>`);
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^[-*•]\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    if (/^!\[([^\]]*)\]\(((?:https:\/\/|\/img\/)[^\s"'<>)]+)\)$/.test(trimmed)) {
      out.push(renderInlineMd(trimmed));
      i += 1;
      continue;
    }

    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(```|#{1,3}\s|>|[-*•]\s|\d+\.\s|[-*_]{3,}$|[一二三四五六七八九十]+、.{2,50}$)/.test(lines[i].trim()) &&
      !(lines[i].includes("|") && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[i + 1].trim()))
    ) {
      pLines.push(renderInlineMd(lines[i].trim()));
      i += 1;
    }
    out.push(`<p>${pLines.join("<br />")}</p>`);
  }
  return out.join("\n");
}

function formatDateCN(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function renderNotFound() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>帖子不存在 - FigCN 社区论坛</title>
  <meta name="robots" content="noindex, follow" />
  <link rel="icon" type="image/svg+xml" href="/icon.svg" />
  <link rel="stylesheet" href="/style.css?v=304" />
</head>
<body>
  <div class="ambient" aria-hidden="true"></div>
  <header>
    <div class="container nav">
      <a class="brand" href="/">
        <img src="/icon.svg" alt="FigCN Logo" width="28" height="28" />
        <span>FigCN</span>
      </a>
      <nav class="nav-links" aria-label="主导航">
        <a href="/#features">核心特性</a>
        <a href="/compare.html">方案对比</a>
        <a href="/help.html">使用帮助</a>
        <a href="/community.html">社区论坛</a>
      </nav>
    </div>
  </header>
  <main class="container" style="padding: 96px 24px; text-align: center;">
    <h1 style="font-size: 28px; margin-bottom: 12px;">帖子不存在或已被删除</h1>
    <p style="color: var(--muted); margin-bottom: 28px;">该主题可能已被作者或管理员移除，你可以返回社区浏览其他讨论。</p>
    <a class="btn btn-white" href="/community.html">返回 FigCN 社区论坛</a>
  </main>
  <script src="/lightbox.js?v=1" defer></script>
</body>
</html>`;
}

export default async function handler(req, res) {
  const id = Number(req.query?.id || 0);
  if (!Number.isInteger(id) || id <= 0) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(404).send(renderNotFound());
  }

  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(503).send(renderNotFound());
  }

  const sql = neon(dbUrl);

  try {
    const [post] = await sql`
      SELECT id, title, nickname, platform, category, rating, content, cover_image,
             likes, views, pinned, status, is_admin, last_reply_at, created_at
      FROM figcn_feedback
      WHERE id = ${id}
    `;

    if (!post) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "public, s-maxage=30");
      return res.status(404).send(renderNotFound());
    }

    const [replies, related] = await Promise.all([
      sql`
        SELECT id, nickname, reply_to, content, is_admin, created_at
        FROM figcn_replies
        WHERE post_id = ${id}
        ORDER BY created_at ASC
      `,
      sql`
        SELECT id, title, category, content, created_at
        FROM figcn_feedback
        WHERE id <> ${id}
        ORDER BY pinned DESC, last_reply_at DESC
        LIMIT 6
      `,
    ]);

    const catKey = CAT_LABELS[post.category] ? post.category : "review";
    const catName = CAT_LABELS[catKey];
    const rawTitle = (post.title || "").trim() || (post.content || "").trim().slice(0, 42);
    const pageTitle = `${rawTitle} - ${catName} - FigCN 社区论坛`;
    const cleanDesc = (post.content || "").replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/\s+/g, " ").trim().slice(0, 155);
    const canonical = `${SITE}/post/${post.id}`;
    const coverUrl = (post.cover_image || "").trim();
    const ogImage = coverUrl
      ? (coverUrl.startsWith("http") ? coverUrl : `${SITE}${coverUrl}`)
      : `${SITE}/preview.png`;
    const createdIso = new Date(post.created_at).toISOString();
    const modifiedIso = new Date(post.last_reply_at || post.created_at).toISOString();

    const forumSchema = {
      "@context": "https://schema.org",
      "@type": "DiscussionForumPosting",
      "@id": canonical,
      "url": canonical,
      "headline": rawTitle,
      "text": post.content || "",
      "image": ogImage,
      "articleSection": catName,
      "inLanguage": "zh-CN",
      "datePublished": createdIso,
      "dateModified": modifiedIso,
      "author": {
        "@type": "Person",
        "name": post.nickname || "匿名设计师",
        "url": post.is_admin || String(post.nickname || "").toLowerCase() === "kailous"
          ? "https://github.com/kailous"
          : `${SITE}/community.html?q=${encodeURIComponent(post.nickname || "匿名设计师")}`,
      },
      "publisher": {
        "@type": "Organization",
        "name": "FigCN",
        "url": `${SITE}/`,
        "logo": {
          "@type": "ImageObject",
          "url": `${SITE}/apple-touch-icon.png`,
        },
      },
      "interactionStatistic": [
        {
          "@type": "InteractionCounter",
          "interactionType": "https://schema.org/LikeAction",
          "userInteractionCount": Number(post.likes || 0),
        },
        {
          "@type": "InteractionCounter",
          "interactionType": "https://schema.org/CommentAction",
          "userInteractionCount": replies.length,
        },
        {
          "@type": "InteractionCounter",
          "interactionType": "https://schema.org/ViewAction",
          "userInteractionCount": Number(post.views || 0),
        },
      ],
      "comment": replies.map((r) => ({
        "@type": "Comment",
        "text": r.content || "",
        "datePublished": new Date(r.created_at).toISOString(),
        "author": {
          "@type": "Person",
          "name": r.nickname || "热心网友",
          "url": r.is_admin || String(r.nickname || "").toLowerCase() === "kailous"
            ? "https://github.com/kailous"
            : `${SITE}/community.html?q=${encodeURIComponent(r.nickname || "热心网友")}`,
        },
      })),
    };

    const breadcrumbSchema = {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "首页", "item": `${SITE}/` },
        { "@type": "ListItem", "position": 2, "name": "社区论坛", "item": `${SITE}/community.html` },
        { "@type": "ListItem", "position": 3, "name": rawTitle, "item": canonical },
      ],
    };

    const statusBadge =
      post.status && STATUS_LABELS[post.status]
        ? `<span class="ssr-badge st-${escHtml(post.status)}">${escHtml(STATUS_LABELS[post.status])}</span>`
        : "";
    const pinBadge = post.pinned ? `<span class="ssr-badge pin">📌 置顶</span>` : "";
    const adminBadge = post.is_admin ? `<span class="ssr-badge admin">官方作者</span>` : "";
    const starsHtml =
      catKey === "review"
        ? `<span class="ssr-stars" aria-label="${Number(post.rating || 5)} 星好评">${"★".repeat(
            Math.max(1, Math.min(5, Number(post.rating || 5)))
          )}</span>`
        : "";

    const repliesHtml =
      replies.length === 0
        ? `<p class="ssr-empty">暂无回复，欢迎前往社区论坛抢占沙发参与讨论。</p>`
        : replies
            .map((r, idx) => {
              const rAdmin = r.is_admin ? `<span class="ssr-badge admin">官方作者</span>` : "";
              const rTarget = r.reply_to
                ? `<span class="ssr-mention">@${escHtml(r.reply_to)}</span> `
                : "";
              return `<article class="ssr-reply" id="reply-${r.id}">
        <div class="ssr-reply-head">
          <div class="ssr-reply-author">
            <strong>${escHtml(r.nickname || "热心网友")}</strong>
            ${rAdmin}
            <span class="ssr-time">${escHtml(formatDateCN(r.created_at))}</span>
          </div>
          <span class="ssr-floor">#${idx + 1}</span>
        </div>
        <div class="ssr-reply-body">${rTarget}${escHtml(r.content || "")}</div>
      </article>`;
            })
            .join("\n");

    const relatedHtml =
      related.length === 0
        ? ""
        : `<aside class="ssr-related" aria-label="社区更多讨论">
      <h2>社区最新讨论</h2>
      <ul>
        ${related
          .map((item) => {
            const t = (item.title || "").trim() || (item.content || "").trim().slice(0, 42);
            const c = CAT_LABELS[item.category] || "社区讨论";
            return `<li><a href="/post/${item.id}"><span class="rel-cat">${escHtml(c)}</span><span>${escHtml(t)}</span></a></li>`;
          })
          .join("\n        ")}
      </ul>
    </aside>`;

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(pageTitle)}</title>
  <meta name="description" content="${escHtml(cleanDesc)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${canonical}" />
  <link rel="icon" type="image/svg+xml" href="/icon.svg" />

  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="FigCN 社区论坛" />
  <meta property="og:title" content="${escHtml(pageTitle)}" />
  <meta property="og:description" content="${escHtml(cleanDesc)}" />
  <meta property="og:url" content="${canonical}" />
  <meta property="og:image" content="${escHtml(ogImage)}" />
  <meta property="article:published_time" content="${createdIso}" />
  <meta property="article:modified_time" content="${modifiedIso}" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escHtml(pageTitle)}" />
  <meta name="twitter:description" content="${escHtml(cleanDesc)}" />
  <meta name="twitter:image" content="${escHtml(ogImage)}" />

  <link rel="stylesheet" href="/style.css?v=304" />

  <script type="application/ld+json">${escJsonLd(forumSchema)}</script>
  <script type="application/ld+json">${escJsonLd(breadcrumbSchema)}</script>

  <style>
    .ssr-wrap { max-width: 860px; margin: 0 auto; padding: 36px 24px 88px; }
    .ssr-crumb { display: flex; flex-wrap: wrap; gap: 8px; font-size: 13px; color: var(--muted); margin-bottom: 20px; }
    .ssr-crumb a { color: var(--muted); }
    .ssr-crumb a:hover { color: var(--text); }
    .ssr-card {
      padding: 28px 30px;
      border-radius: 20px;
      background: var(--surface);
      border: 1px solid var(--border);
    }
    .ssr-badges { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
    .ssr-badge {
      display: inline-flex; align-items: center;
      font-size: 12px; padding: 3px 10px; border-radius: 999px;
      background: rgba(255,255,255,0.06); color: var(--muted);
    }
    .ssr-badge.pin { background: rgba(251,191,36,0.14); color: #fcd34d; }
    .ssr-badge.admin { background: rgba(56,189,248,0.16); color: #7dd3fc; font-weight: 600; }
    .ssr-badge.st-resolved { background: rgba(52,211,153,0.16); color: #6ee7b7; }
    .ssr-badge.st-planned { background: rgba(167,139,250,0.16); color: #c4b5fd; }
    .ssr-badge.st-announcement { background: rgba(244,114,182,0.16); color: #f9a8d4; }
    .ssr-title { font-size: clamp(22px, 3vw, 30px); line-height: 1.35; letter-spacing: -0.02em; margin-bottom: 12px; }
    .ssr-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; font-size: 13px; color: var(--muted); padding-bottom: 18px; border-bottom: 1px solid var(--border); }
    .ssr-meta strong { color: var(--text); }
    .ssr-stars { color: #fbbf24; letter-spacing: 1px; }
    .ssr-cover { margin: 20px 0 4px; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); background: rgba(255,255,255,0.03); }
    .ssr-cover img { width: 100%; max-height: 460px; object-fit: cover; display: block; }
    .ssr-inline-img { margin: 14px 0; border-radius: 12px; overflow: hidden; border: 1px solid var(--border); background: rgba(255,255,255,0.03); }
    .ssr-inline-img img { max-width: 100%; max-height: 520px; width: auto; height: auto; display: block; }
    .ssr-body { margin-top: 22px; font-size: 15.5px; line-height: 1.85; color: #cbd5e1; word-break: break-word; }
    .ssr-body > :first-child { margin-top: 0; }
    .ssr-body > :last-child { margin-bottom: 0; }
    .ssr-body h2 { font-size: 19.5px; font-weight: 700; color: #f8fafc; margin: 26px 0 12px; padding-bottom: 8px; border-bottom: 1px solid rgba(255,255,255,0.08); line-height: 1.4; }
    .ssr-body h3 { font-size: 16.8px; font-weight: 700; color: #f1f5f9; margin: 20px 0 8px; line-height: 1.45; }
    .ssr-body p { margin: 0 0 13px; color: #cbd5e1; }
    .ssr-body strong { color: #f8fafc; font-weight: 600; }
    .ssr-body ul, .ssr-body ol { margin: 6px 0 14px; padding-left: 22px; }
    .ssr-body li { margin-bottom: 7px; line-height: 1.78; color: #cbd5e1; }
    .ssr-body blockquote { margin: 14px 0; padding: 10px 16px; border-left: 3px solid #38bdf8; background: rgba(56,189,248,0.06); border-radius: 0 12px 12px 0; font-size: 14.5px; }
    .ssr-body code { font-family: ui-monospace, Menlo, monospace; font-size: 13.5px; padding: 2px 6px; border-radius: 6px; background: rgba(255,255,255,0.08); color: #7dd3fc; }
    .ssr-body pre { margin: 14px 0; padding: 14px 16px; border-radius: 12px; background: rgba(0,0,0,0.42); border: 1px solid rgba(255,255,255,0.09); overflow-x: auto; }
    .ssr-body pre code { background: transparent; padding: 0; color: #e2e8f0; }
    .ssr-body hr { border: 0; border-top: 1px solid rgba(255,255,255,0.08); margin: 20px 0; }
    .ssr-body a { color: #7dd3fc; text-decoration: none; border-bottom: 1px solid rgba(125,211,252,0.35); }
    .ssr-table-wrap { margin: 14px 0 18px; overflow-x: auto; border-radius: 12px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.02); }
    .ssr-body table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 1.6; }
    .ssr-body th, .ssr-body td { padding: 10px 14px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.07); }
    .ssr-body th { background: rgba(255,255,255,0.05); color: #f8fafc; font-weight: 600; font-size: 13.5px; white-space: nowrap; }
    .ssr-body td { color: #cbd5e1; }
    .ssr-body tbody tr:last-child td { border-bottom: 0; }
    .ssr-actions {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; margin-top: 24px; padding-top: 18px; border-top: 1px solid var(--border);
    }
    .ssr-stats { display: flex; gap: 16px; font-size: 13.5px; color: var(--muted); }
    .ssr-cta-group { display: flex; flex-wrap: wrap; gap: 10px; }
    .ssr-replies { margin-top: 28px; }
    .ssr-replies h2 { font-size: 17px; margin-bottom: 14px; }
    .ssr-reply {
      padding: 18px 20px; border-radius: 16px;
      background: var(--surface); border: 1px solid var(--border);
      margin-bottom: 12px;
    }
    .ssr-reply-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: 13px; }
    .ssr-reply-author { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ssr-time, .ssr-floor { color: var(--muted); font-size: 12.5px; }
    .ssr-mention { color: #7dd3fc; font-weight: 500; }
    .ssr-reply-body { font-size: 14.5px; line-height: 1.75; color: #cbd5e1; white-space: pre-wrap; word-break: break-word; }
    .ssr-empty { padding: 20px; border-radius: 14px; background: var(--surface); border: 1px solid var(--border); color: var(--muted); font-size: 14px; }
    .ssr-related { margin-top: 36px; padding: 22px 24px; border-radius: 18px; background: var(--surface); border: 1px solid var(--border); }
    .ssr-related h2 { font-size: 16px; margin-bottom: 12px; }
    .ssr-related ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
    .ssr-related a {
      display: flex; align-items: center; gap: 10px;
      padding: 8px 10px; border-radius: 10px; color: #cbd5e1; font-size: 14px;
      transition: background 0.15s ease;
    }
    .ssr-related a:hover { background: rgba(255,255,255,0.05); color: #ffffff; }
    .rel-cat { font-size: 11.5px; padding: 2px 8px; border-radius: 999px; background: rgba(255,255,255,0.06); color: var(--muted); flex-shrink: 0; }
    .ssr-promo {
      margin-top: 28px; padding: 20px 24px; border-radius: 18px;
      background: linear-gradient(135deg, rgba(56,189,248,0.08), rgba(167,139,250,0.08));
      border: 1px solid var(--border);
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px;
    }
    .ssr-promo p { color: var(--muted); font-size: 13.5px; margin-top: 4px; }
  </style>
</head>
<body>
  <div class="ambient" aria-hidden="true"></div>

  <header>
    <div class="container nav">
      <a class="brand" href="/">
        <img src="/icon.svg" alt="FigCN Logo" width="28" height="28" />
        <span>FigCN</span>
      </a>
      <nav class="nav-links" aria-label="主导航">
        <a href="/#features">核心特性</a>
        <a href="/compare.html">方案对比</a>
        <a href="/help.html">使用帮助</a>
        <a href="/community.html">社区论坛</a>
        <a class="nav-star" href="https://github.com/kailous/FigCN" target="_blank" rel="noopener noreferrer">★ Star</a>
      </nav>
    </div>
  </header>

  <main class="ssr-wrap">
    <nav class="ssr-crumb" aria-label="面包屑导航">
      <a href="/">首页</a>
      <span>/</span>
      <a href="/community.html">社区论坛</a>
      <span>/</span>
      <a href="/community.html?cat=${escHtml(catKey)}">${escHtml(catName)}</a>
      <span>/</span>
      <span>#${post.id}</span>
    </nav>

    <article class="ssr-card">
      <div class="ssr-badges">
        ${pinBadge}
        ${statusBadge}
        <span class="ssr-badge">${escHtml(catName)}</span>
        <span class="ssr-badge">${escHtml(post.platform || "macOS")}</span>
        ${adminBadge}
      </div>

      <h1 class="ssr-title">${escHtml(rawTitle)}</h1>

      <div class="ssr-meta">
        <span>作者：<strong>${escHtml(post.nickname || "匿名设计师")}</strong></span>
        <span>发布于 <time datetime="${createdIso}">${escHtml(formatDateCN(post.created_at))}</time></span>
        ${starsHtml}
      </div>

      ${coverUrl ? `<figure class="ssr-cover"><img src="${escHtml(coverUrl)}" alt="${escHtml(rawTitle)}" loading="eager" decoding="async" referrerpolicy="no-referrer" /></figure>` : ""}

      <div class="ssr-body">${renderSsrBody(post.content || "")}</div>

      <div class="ssr-actions">
        <div class="ssr-stats">
          <span>👍 ${Number(post.likes || 0)} 赞</span>
          <span>💬 ${replies.length} 条回复</span>
          <span>👁 ${Number(post.views || 0)} 浏览</span>
        </div>
        <div class="ssr-cta-group">
          <a class="btn btn-white" href="/community.html?post=${post.id}">参与回复 / 点赞 →</a>
          <a class="btn btn-ghost" href="/community.html">返回全部帖子</a>
        </div>
      </div>
    </article>

    <section class="ssr-replies" aria-label="帖子回复">
      <h2>全部回复（${replies.length}）</h2>
      ${repliesHtml}
    </section>

    <div class="ssr-promo">
      <div>
        <strong>还没有体验 FigCN？</strong>
        <p>免费开源 · 零修改官方客户端 · 原生 Figma 中文汉化与智能加速（macOS / Windows）</p>
      </div>
      <a class="btn btn-white" href="/">免费下载 FigCN →</a>
    </div>

    ${relatedHtml}
  </main>

  <footer class="container">
    <span>FigCN · 开源 Figma 汉化与加速助手</span>
    <span>
      <a href="/">官网首页</a> ·
      <a href="/community.html">社区论坛</a> ·
      <a href="/compare.html">方案对比</a> ·
      <a href="/help.html">使用帮助</a> ·
      <a href="/changelog.html">更新日志</a> ·
      <a href="https://github.com/kailous/FigCN" target="_blank" rel="noopener noreferrer">GitHub</a>
    </span>
  </footer>
  <script src="/lightbox.js?v=1" defer></script>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).send(html);
  } catch (err) {
    console.error("ssr post error:", err);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(500).send(renderNotFound());
  }
}
