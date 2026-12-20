import { neon } from "@neondatabase/serverless";

const SITE = "https://figcn.rainforest.org.cn";

const CAT_LABELS = {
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

function renderSsrBody(text) {
  const src = String(text || "");
  const re = /!\[([^\]]*)\]\(((?:https:\/\/|\/img\/)[^\s"'<>)]+)\)/g;
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) out += escHtml(src.slice(last, m.index));
    const alt = escHtml(m[1] || "帖子插图");
    const url = escHtml(m[2]);
    out += `<figure class="ssr-inline-img"><img src="${url}" alt="${alt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></figure>`;
    last = re.lastIndex;
  }
  if (last < src.length) out += escHtml(src.slice(last));
  return out;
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
    .ssr-body { margin-top: 20px; font-size: 15.5px; line-height: 1.85; color: #e2e8f0; white-space: pre-wrap; word-break: break-word; }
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
        <strong>还没有体验 FigCN 3.0？</strong>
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
