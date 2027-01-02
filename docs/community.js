(function initFullForum() {
  const CAT_LABELS = {
    news: "📰 官方动态",
    review: "⭐ 使用评价",
    bug: "🐞 Bug 反馈",
    feature: "💡 功能建议",
    help: "🙋 问题求助",
    chat: "💬 经验交流",
  };
  const STATUS_LABELS = {
    open: "",
    resolved: "✓ 已解决",
    planned: "🚀 已采纳",
    announcement: "📢 官方公告",
  };
  const CAT_TEMPLATES = {
    review: "【使用场景】Figma 官方桌面端 / 网页版\n【最满意的功能】\n【希望改进的地方】",
    bug: "【FigCN 版本】请填写实际版本\n【系统版本】如 macOS 15.x / Windows 11\n【网络模式】自动适配 / 手动指定 / 强制直连，是否使用 TUN 或 VPN\n【问题描述】\n【复现步骤】\n1. \n2. \n【面板提示及日志（请隐去账号、代理地址和文件链接）】",
    feature: "【希望新增的功能】\n【使用场景】\n【期望效果】",
    help: "【系统与版本】请填写系统和 FigCN 实际版本\n【卡在哪一步】安装证书 / 网络适配 / 汉化检测 / AI MCP / 其他\n【目前看到的现象或提示】",
    news: "## 更新速览\n\n## 深度解读与实战影响\n\n## FigCN 汉化适配说明\n",
    chat: "【分享主题】\n【正文内容】",
  };
  const STAR_HINTS = ["", "1 分 · 体验不好", "2 分 · 有待改进", "3 分 · 还可以", "4 分 · 很好用", "5 分 · 非常推荐"];
  const allTplValues = new Set(Object.values(CAT_TEMPLATES).map((s) => s.trim()));

  // DOM refs
  const listView = document.getElementById("listView");
  const detailView = document.getElementById("detailView");
  const threadList = document.getElementById("threadList");
  const loadMoreBtn = document.getElementById("loadMoreBtn");
  const searchInput = document.getElementById("searchInput");
  const sideItems = Array.from(document.querySelectorAll("#sideNav .side-item"));
  const sortBtns = Array.from(document.querySelectorAll("#sortGroup .sort-btn"));
  const statCountEl = document.getElementById("statCount");
  const statAvgEl = document.getElementById("statAvg");

  // Composer modal refs
  const composerModal = document.getElementById("composerModal");
  const composerForm = document.getElementById("composerForm");
  const openComposerBtn = document.getElementById("openComposerBtn");
  const closeComposerBtn = document.getElementById("closeComposerBtn");
  const catBtns = Array.from(document.querySelectorAll("#catPicker .forum-cat-btn"));
  const platBtns = Array.from(document.querySelectorAll("#platPicker .fb-plat"));
  const starBtns = Array.from(document.querySelectorAll("#starPicker .fb-star"));
  const ratingRow = document.getElementById("ratingRow");
  const starHintEl = document.getElementById("starHint");
  const titleEl = document.getElementById("postTitle");
  const nickEl = document.getElementById("postNick");
  const contentEl = document.getElementById("postContent");
  const applyTplBtn = document.getElementById("applyTplBtn");
  const postMsgEl = document.getElementById("postMsg");
  const postSubmitBtn = document.getElementById("postSubmitBtn");

  // Detail refs
  const backToListBtn = document.getElementById("backToListBtn");
  const copyLinkBtn = document.getElementById("copyLinkBtn");
  const detailCard = document.getElementById("detailCard");
  const repliesHeading = document.getElementById("repliesHeading");
  const repliesList = document.getElementById("repliesList");
  const detailReplyForm = document.getElementById("detailReplyForm");
  const replyToBanner = document.getElementById("replyToBanner");
  const replyToNameEl = document.getElementById("replyToName");
  const cancelReplyToBtn = document.getElementById("cancelReplyToBtn");
  const replyNickEl = document.getElementById("replyNick");
  const replyContentEl = document.getElementById("replyContent");
  const replyMsgEl = document.getElementById("replyMsg");
  const replySubmitBtn = document.getElementById("replySubmitBtn");
  const adminToggleBtn = document.getElementById("adminToggleBtn");

  if (!threadList || !composerForm) return;

  // State
  let activeFilter = "all";
  let activeSort = "active";
  let searchQuery = "";
  let currentPage = 1;
  let currentPostId = null;
  let listRequest = 0;
  let detailRequest = 0;
  let renderedPostId = null;
  const drafts = new Map();
  let replyToUser = "";
  let selectedCat = "review";
  let selectedPlat = "macOS";
  let selectedRating = 5;

  function getAdminToken() {
    try { return localStorage.getItem("figcn_admin_token") || ""; } catch { return ""; }
  }
  function setAdminToken(tok) {
    try {
      if (tok) localStorage.setItem("figcn_admin_token", tok);
      else localStorage.removeItem("figcn_admin_token");
    } catch {}
    refreshAdminBtn();
  }
  function isAdminLoggedIn() { return Boolean(getAdminToken()); }

  function refreshAdminBtn() {
    if (!adminToggleBtn) return;
    const on = isAdminLoggedIn();
    adminToggleBtn.classList.toggle("active", on);
    const fontReviewLink = document.getElementById("fontReviewLink");
    if (fontReviewLink) fontReviewLink.hidden = !on;
    adminToggleBtn.textContent = on ? "✓ 官方作者模式" : "🔑 管理员";
  }

  function apiHeaders() {
    const h = { "Content-Type": "application/json", Accept: "application/json" };
    const tok = getAdminToken();
    if (tok) h["x-admin-token"] = tok;
    return h;
  }

  function getLikedSet() {
    try { return new Set(JSON.parse(localStorage.getItem("figcn_liked_posts") || "[]")); } catch { return new Set(); }
  }
  function saveLikedSet(set) {
    try { localStorage.setItem("figcn_liked_posts", JSON.stringify(Array.from(set))); } catch {}
  }

  function formatTime(iso) {
    try {
      const d = new Date(iso);
      const diff = (Date.now() - d.getTime()) / 1000;
      if (diff < 60) return "刚刚";
      if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
      if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    } catch { return ""; }
  }

  // Admin Login / Logout
  adminToggleBtn?.addEventListener("click", async () => {
    if (isAdminLoggedIn()) {
      if (confirm("确定退出官方作者管理员模式吗？")) {
        setAdminToken("");
        if (currentPostId) openPostDetail(currentPostId, false);
      }
      return;
    }
    const input = prompt("请输入你在 Vercel 配置的 ADMIN_TOKEN 口令：");
    if (!input) return;
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-token": input.trim() },
        body: JSON.stringify({ action: "admin_verify" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "验证失败");
      setAdminToken(input.trim());
      alert("验证成功！已进入官方作者模式，你可以置顶、修改状态、删除帖子，发帖与回复将带有「官方作者」认证徽章。");
      if (currentPostId) openPostDetail(currentPostId, false);
    } catch (err) {
      alert(err?.message || "口令错误");
    }
  });

  // Composer helpers
  function syncTemplate(cat, force) {
    if (!contentEl) return;
    const tpl = CAT_TEMPLATES[cat] || "";
    contentEl.placeholder = tpl;
    const cur = contentEl.value.trim();
    if (force || cur === "" || allTplValues.has(cur)) contentEl.value = tpl;
  }

  function renderStars(val) {
    starBtns.forEach((b) => b.classList.toggle("active", Number(b.dataset.val) <= val));
    if (starHintEl) starHintEl.textContent = STAR_HINTS[val] || "";
  }

  function openComposer(defaultCat) {
    if (defaultCat && CAT_LABELS[defaultCat]) {
      selectedCat = defaultCat;
    } else if (activeFilter !== "all" && CAT_LABELS[activeFilter]) {
      selectedCat = activeFilter;
    }
    catBtns.forEach((b) => b.classList.toggle("active", b.dataset.cat === selectedCat));
    if (ratingRow) ratingRow.hidden = selectedCat !== "review";
    syncTemplate(selectedCat, false);
    if (postMsgEl) { postMsgEl.textContent = ""; postMsgEl.className = "fb-msg"; }
    composerModal.hidden = false;
    titleEl?.focus();
  }

  function closeComposer() {
    composerModal.hidden = true;
  }

  openComposerBtn?.addEventListener("click", () => openComposer());
  closeComposerBtn?.addEventListener("click", closeComposer);
  composerModal?.addEventListener("click", (e) => { if (e.target === composerModal) closeComposer(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !composerModal.hidden) closeComposer(); });

  catBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedCat = btn.dataset.cat || "review";
      catBtns.forEach((b) => b.classList.toggle("active", b === btn));
      if (ratingRow) ratingRow.hidden = selectedCat !== "review";
      syncTemplate(selectedCat, false);
    });
  });

  platBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPlat = btn.dataset.plat || "macOS";
      platBtns.forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  starBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedRating = Number(btn.dataset.val) || 5;
      renderStars(selectedRating);
    });
  });

  applyTplBtn?.addEventListener("click", () => {
    syncTemplate(selectedCat, true);
    contentEl?.focus();
  });

  // Client-side image compression + upload helper
  const uploadCoverBtn = document.getElementById("uploadCoverBtn");
  const coverFileInput = document.getElementById("coverFileInput");
  const insertImgBtn = document.getElementById("insertImgBtn");
  const inlineFileInput = document.getElementById("inlineFileInput");
  const coverInputEl = document.getElementById("postCover");

  function compressImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith("image/")) {
        reject(new Error("请选择图片文件"));
        return;
      }
      if (file.type === "image/gif" && file.size <= 850 * 1024) {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("无法解析该图片"));
        img.onload = () => {
          const maxW = 1280;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxW) {
            h = Math.round((h * maxW) / w);
            w = maxW;
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          let out = canvas.toDataURL("image/webp", 0.82);
          if (!out.startsWith("data:image/webp")) {
            out = canvas.toDataURL("image/jpeg", 0.84);
          }
          resolve(out);
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  async function uploadImageFile(file) {
    const dataUrl = await compressImageToDataUrl(file);
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: apiHeaders(),
      body: JSON.stringify({ dataUrl }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.url) throw new Error(data.error || "图片上传失败");
    return data.url;
  }

  function insertAtCursor(el, snippet) {
    if (!el) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const before = el.value.slice(0, start);
    const after = el.value.slice(end);
    el.value = before + snippet + after;
    const pos = start + snippet.length;
    el.setSelectionRange(pos, pos);
    el.focus();
  }

  async function handleInlineUpload(file) {
    if (!file) return;
    const oldText = insertImgBtn ? insertImgBtn.textContent : "";
    if (insertImgBtn) { insertImgBtn.disabled = true; insertImgBtn.textContent = "⏳ 上传中…"; }
    if (postMsgEl) { postMsgEl.textContent = "正在压缩并上传图片…"; postMsgEl.className = "fb-msg"; }
    try {
      const url = await uploadImageFile(file);
      const prefix = contentEl.value && !contentEl.value.endsWith("\n") ? "\n" : "";
      insertAtCursor(contentEl, `${prefix}![截图](${url})\n`);
      if (coverInputEl && !coverInputEl.value.trim()) {
        coverInputEl.value = url;
      }
      if (postMsgEl) { postMsgEl.textContent = "✓ 图片已插入正文"; postMsgEl.className = "fb-msg ok"; }
    } catch (err) {
      if (postMsgEl) { postMsgEl.textContent = err?.message || "图片上传失败"; postMsgEl.className = "fb-msg err"; }
    } finally {
      if (insertImgBtn) { insertImgBtn.disabled = false; insertImgBtn.textContent = oldText || "🖼 插入图片"; }
    }
  }

  uploadCoverBtn?.addEventListener("click", () => coverFileInput?.click());
  coverFileInput?.addEventListener("change", async () => {
    const file = coverFileInput.files?.[0];
    coverFileInput.value = "";
    if (!file) return;
    const oldText = uploadCoverBtn.textContent;
    uploadCoverBtn.disabled = true;
    uploadCoverBtn.textContent = "⏳ 上传中…";
    try {
      const url = await uploadImageFile(file);
      if (coverInputEl) coverInputEl.value = url;
      if (postMsgEl) { postMsgEl.textContent = "✓ 封面图上传成功"; postMsgEl.className = "fb-msg ok"; }
    } catch (err) {
      if (postMsgEl) { postMsgEl.textContent = err?.message || "封面上传失败"; postMsgEl.className = "fb-msg err"; }
    } finally {
      uploadCoverBtn.disabled = false;
      uploadCoverBtn.textContent = oldText;
    }
  });

  insertImgBtn?.addEventListener("click", () => inlineFileInput?.click());
  inlineFileInput?.addEventListener("change", () => {
    const file = inlineFileInput.files?.[0];
    inlineFileInput.value = "";
    if (file) handleInlineUpload(file);
  });

  contentEl?.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) handleInlineUpload(file);
        break;
      }
    }
  });

  // Safe zero-dependency Markdown renderer (100% XSS-proof: escapes all HTML first)
  function escHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderInlineMd(raw) {
    let s = escHtml(raw);
    // Inline code first (protect content inside backticks)
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => {
      codes.push(`<code>${c}</code>`);
      return `\u0000CODE${codes.length - 1}\u0000`;
    });
    // Images ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(((?:https:\/\/|\/img\/)[^\s)]+)\)/g, (_, alt, url) =>
      `<figure class="inline-img-wrap"><img src="${url}" alt="${alt || "帖子插图"}" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></figure>`
    );
    // Markdown links [text](https://...)
    s = s.replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (_, label, url) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`
    );
    // Bare https:// URLs not already inside quotes/tags
    s = s.replace(/(^|[\s(>：:])(https:\/\/[^\s<)"']+)/g, (_, pre, url) =>
      `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>`
    );
    // Bold **text**
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    // Restore inline code
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)] || "");
    return s;
  }

  function markdownToSafeHtml(text) {
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Fenced code block ```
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

      // Horizontal rule
      if (/^[-*_]{3,}$/.test(trimmed)) {
        out.push("<hr />");
        i += 1;
        continue;
      }

      // Headings: ## / ### or auto-styled Chinese major headings like 一、... 二、...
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

      // GFM Table: | a | b | followed by | --- | --- |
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
        out.push(`<div class="md-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }

      // Blockquote >
      if (trimmed.startsWith(">")) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          qLines.push(renderInlineMd(lines[i].trim().replace(/^>\s?/, "")));
          i += 1;
        }
        out.push(`<blockquote>${qLines.join("<br />")}</blockquote>`);
        continue;
      }

      // Unordered list - / * / •
      if (/^[-*•]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^[-*•]\s+/, ""))}</li>`);
          i += 1;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list 1. / 2.
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(`<li>${renderInlineMd(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
          i += 1;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Standalone image line
      if (/^!\[([^\]]*)\]\(((?:https:\/\/|\/img\/)[^\s)]+)\)$/.test(trimmed)) {
        out.push(renderInlineMd(trimmed));
        i += 1;
        continue;
      }

      // Regular paragraph (merge consecutive plain lines until blank/block)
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

  function renderRichBody(container, text) {
    container.className = "detail-body md-prose";
    container.innerHTML = markdownToSafeHtml(text);
    container.querySelectorAll(".inline-img-wrap img").forEach((img) => {
      img.addEventListener("click", () => window.open(img.src, "_blank", "noopener,noreferrer"));
    });
  }

  // Render badge helper
  function mkBadge(text, cls) {
    const s = document.createElement("span");
    s.className = `t-badge ${cls || ""}`;
    s.textContent = text;
    return s;
  }

  // Create Thread Row in List View
  function createThreadRow(post) {
    const row = document.createElement("article");
    row.className = "thread-row" + (post.pinned ? " pinned" : "");

    const left = document.createElement("div");
    left.className = "thread-left";

    const badges = document.createElement("div");
    badges.className = "thread-badges";
    if (post.pinned) badges.appendChild(mkBadge("📌 置顶", "pin"));
    if (post.status && STATUS_LABELS[post.status]) {
      badges.appendChild(mkBadge(STATUS_LABELS[post.status], `st-${post.status}`));
    }
    const catKey = CAT_LABELS[post.category] ? post.category : "review";
    badges.appendChild(mkBadge(CAT_LABELS[catKey], `cat-${catKey}`));
    badges.appendChild(mkBadge(post.platform || "macOS", ""));
    if (post.is_admin) badges.appendChild(mkBadge("官方作者", "admin"));

    const displayTitle = post.title || (post.content || "").slice(0, 36);
    const title = document.createElement("h2");
    title.className = "thread-title";
    const titleLink = document.createElement("a");
    titleLink.className = "thread-title-link";
    titleLink.href = `/post/${post.id}`;
    titleLink.textContent = displayTitle;
    titleLink.addEventListener("click", (e) => {
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
        e.preventDefault();
      }
    });
    title.appendChild(titleLink);

    const showExcerpt = Boolean(post.title) || (post.content || "").length > 36;
    const excerpt = document.createElement("p");
    excerpt.className = "thread-excerpt";
    excerpt.textContent = (post.content || "")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "[图片]")
      .replace(/```[\s\S]*?```/g, "[代码]")
      .replace(/[#>*`]/g, "")
      .replace(/\s+/g, " ")
      .trim();

    const meta = document.createElement("div");
    meta.className = "thread-meta";
    const author = document.createElement("strong");
    author.textContent = post.nickname || "匿名设计师";
    const time = document.createElement("span");
    time.textContent = `发布于 ${formatTime(post.created_at)}`;
    meta.append(author, time);
    if (catKey === "review") {
      const st = document.createElement("span");
      st.style.color = "#fbbf24";
      st.textContent = "★".repeat(Math.max(1, Math.min(5, Number(post.rating) || 5)));
      meta.appendChild(st);
    }

    if (showExcerpt) left.append(badges, title, excerpt, meta);
    else left.append(badges, title, meta);

    const right = document.createElement("div");
    right.className = "thread-right";
    const stats = document.createElement("div");
    stats.className = "thread-stat-row";
    stats.textContent = `👍 ${post.likes || 0}   💬 ${post.reply_count || 0}   👁 ${post.views || 0}`;
    right.appendChild(stats);
    if (post.cover_image) {
      const thumb = document.createElement("img");
      thumb.className = "thread-thumb";
      thumb.src = post.cover_image;
      thumb.alt = displayTitle;
      thumb.loading = "lazy";
      thumb.decoding = "async";
      thumb.referrerPolicy = "no-referrer";
      right.appendChild(thumb);
    }

    row.append(left, right);
    row.addEventListener("click", () => openPostDetail(post.id, true));
    return row;
  }

  // Load Forum List
  async function loadList(append = false) {
    if (append && loadMoreBtn.disabled) return;
    const request = ++listRequest;
    const page = append ? currentPage + 1 : 1;
    loadMoreBtn.disabled = true;
    if (!append) {
      loadMoreBtn.hidden = true;
      threadList.innerHTML = '<div class="fb-empty">正在加载社区帖子…</div>';
    }
    const params = new URLSearchParams({
      category: activeFilter,
      sort: activeSort,
      page: String(page),
    });
    if (searchQuery) params.set("q", searchQuery);

    try {
      const res = await fetch(`/api/feedback?${params.toString()}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error("load failed");
      const data = await res.json();

      if (request !== listRequest) return;
      if (statCountEl) statCountEl.textContent = String(data.count || 0);
      if (statAvgEl) statAvgEl.textContent = data.avgRating > 0 ? `${Number(data.avgRating).toFixed(1)} ★` : "—";

      const cc = data.catCounts || {};
      document.querySelectorAll("[data-cnt]").forEach((el) => {
        const key = el.getAttribute("data-cnt");
        el.textContent = String(cc[key] || 0);
      });

      if (!append) threadList.innerHTML = "";
      if (!data.configured) {
        threadList.innerHTML = '<div class="fb-empty">社区数据库尚未配置。</div>';
        loadMoreBtn.hidden = true;
        return;
      }
      if (!Array.isArray(data.items) || (data.items.length === 0 && !append)) {
        const empty = document.createElement("div");
        empty.className = "fb-empty";
        empty.textContent = searchQuery
          ? `未找到包含「${searchQuery}」的帖子，试试换个关键词或点击右上角发布新帖。`
          : "该板块暂时还没有帖子，点击右上角「+ 发布新帖」成为第一位发帖人 ✨";
        threadList.appendChild(empty);
        loadMoreBtn.hidden = true;
        return;
      }
      const rows = data.items.map(createThreadRow);
      threadList.append(...rows);
      currentPage = page;
      loadMoreBtn.textContent = "加载更多帖子";
      loadMoreBtn.hidden = !data.hasMore;
    } catch {
      if (request !== listRequest) return;
      if (append) loadMoreBtn.textContent = "加载失败，点击重试";
      else threadList.innerHTML = '<div class="fb-empty">加载失败，请刷新重试。</div>';
    } finally {
      if (request === listRequest) loadMoreBtn.disabled = false;
    }
  }

  // Open Post Detail View
  async function openPostDetail(postId, pushUrl = true) {
    const request = ++detailRequest;
    if (currentPostId !== postId) {
      if (currentPostId) drafts.set(currentPostId, replyContentEl.value);
      replyContentEl.value = drafts.get(postId) || "";
      replyMsgEl.textContent = "";
    }
    currentPostId = postId;
    renderedPostId = null;
    replySubmitBtn.disabled = true;
    replyToUser = "";
    if (replyToBanner) replyToBanner.hidden = true;
    listView.hidden = true;
    detailView.hidden = false;
    detailCard.innerHTML = '<div class="fb-empty">正在加载帖子详情…</div>';
    repliesList.innerHTML = "";
    window.scrollTo({ top: 0, behavior: "smooth" });

    if (pushUrl) {
      const u = new URL(window.location.href);
      u.searchParams.set("post", String(postId));
      window.history.pushState({ postId }, "", u.toString());
    }

    try {
      const res = await fetch(`/api/feedback?id=${postId}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error("帖子不存在或已被删除");
      const data = await res.json();
      if (request !== detailRequest) return;
      if (Number(data.post?.id) !== Number(postId)) throw Error("帖子已变更，请刷新");
      renderPostDetail(data.post);
      renderedPostId = postId;
      replySubmitBtn.disabled = false;
    } catch (err) {
      if (request !== detailRequest) return;
      detailCard.innerHTML = "";
      const e = document.createElement("div");
      e.className = "fb-empty";
      e.textContent = err?.message || "加载失败";
      detailCard.appendChild(e);
    }
  }

  function renderPostDetail(post) {
    const request = detailRequest;
    detailCard.innerHTML = "";
    const catKey = CAT_LABELS[post.category] ? post.category : "review";

    const badges = document.createElement("div");
    badges.className = "thread-badges";
    if (post.pinned) badges.appendChild(mkBadge("📌 置顶", "pin"));
    if (post.status && STATUS_LABELS[post.status]) badges.appendChild(mkBadge(STATUS_LABELS[post.status], `st-${post.status}`));
    badges.appendChild(mkBadge(CAT_LABELS[catKey], `cat-${catKey}`));
    badges.appendChild(mkBadge(post.platform || "macOS", ""));
    if (post.is_admin) badges.appendChild(mkBadge("官方作者", "admin"));

    const h1 = document.createElement("h2");
    h1.className = "detail-title";
    h1.textContent = post.title || (post.content || "").slice(0, 40);

    const meta = document.createElement("div");
    meta.className = "thread-meta";
    const au = document.createElement("strong");
    au.textContent = post.nickname || "匿名设计师";
    const tm = document.createElement("span");
    tm.textContent = `发布于 ${formatTime(post.created_at)} · 浏览 ${post.views || 1}`;
    meta.append(au, tm);
    if (catKey === "review") {
      const st = document.createElement("span");
      st.style.color = "#fbbf24";
      st.textContent = "★".repeat(Math.max(1, Math.min(5, Number(post.rating) || 5)));
      meta.appendChild(st);
    }

    const body = document.createElement("div");
    body.className = "detail-body";
    renderRichBody(body, post.content || "");

    const actions = document.createElement("div");
    actions.className = "detail-actions";

    const likedSet = getLikedSet();
    let likeCount = Number(post.likes) || 0;
    const likeBtn = document.createElement("button");
    likeBtn.type = "button";
    likeBtn.className = "act-btn" + (likedSet.has(post.id) ? " liked" : "");
    likeBtn.textContent = `👍 有帮助 (${likeCount})`;
    likeBtn.addEventListener("click", async () => {
      const s = getLikedSet();
      if (s.has(post.id)) return;
      s.add(post.id);
      saveLikedSet(s);
      likeCount += 1;
      likeBtn.classList.add("liked");
      likeBtn.textContent = `👍 有帮助 (${likeCount})`;
      fetch("/api/feedback", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({ action: "like", postId: post.id }),
      }).catch(() => {});
    });
    actions.appendChild(likeBtn);

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "act-btn";
    shareBtn.textContent = "🔗 复制帖子链接";
    shareBtn.addEventListener("click", () => {
      const shareUrl = `${window.location.origin}/post/${post.id}`;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(shareUrl).then(() => {
          shareBtn.textContent = "✓ 已复制链接";
          setTimeout(() => { shareBtn.textContent = "🔗 复制帖子链接"; }, 1800);
        }).catch(() => {});
      }
    });
    actions.appendChild(shareBtn);

    if (post.cover_image) {
      const fig = document.createElement("figure");
      fig.className = "detail-cover";
      const img = document.createElement("img");
      img.src = post.cover_image;
      img.alt = post.title || "帖子封面图";
      img.loading = "eager";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      fig.appendChild(img);
      detailCard.append(badges, h1, meta, fig, body, actions);
    } else {
      detailCard.append(badges, h1, meta, body, actions);
    }

    // Admin Controls Bar
    if (isAdminLoggedIn()) {
      const adm = document.createElement("div");
      adm.className = "admin-bar";

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.textContent = post.pinned ? "取消置顶" : "📌 置顶帖子";
      pinBtn.addEventListener("click", async () => {
        await fetch("/api/feedback", {
          method: "POST",
          headers: apiHeaders(),
          body: JSON.stringify({ action: "admin_pin", postId: post.id, pinned: !post.pinned }),
        });
        if (request === detailRequest) openPostDetail(post.id, false);
      });

      const statusSel = document.createElement("select");
      [
        ["open", "状态：讨论中"],
        ["resolved", "状态：✓ 已解决"],
        ["planned", "状态：🚀 已采纳"],
        ["announcement", "状态：📢 官方公告"],
      ].forEach(([val, lbl]) => {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = lbl;
        if ((post.status || "open") === val) opt.selected = true;
        statusSel.appendChild(opt);
      });
      statusSel.addEventListener("change", async () => {
        await fetch("/api/feedback", {
          method: "POST",
          headers: apiHeaders(),
          body: JSON.stringify({ action: "admin_status", postId: post.id, status: statusSel.value }),
        });
        if (request === detailRequest) openPostDetail(post.id, false);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "danger";
      delBtn.textContent = "🗑 删除帖子";
      delBtn.addEventListener("click", async () => {
        if (!confirm("确定永久删除该帖子及所有回复？")) return;
        await fetch("/api/feedback", {
          method: "POST",
          headers: apiHeaders(),
          body: JSON.stringify({ action: "admin_delete_post", postId: post.id }),
        });
        if (request === detailRequest) backToList(true);
      });

      adm.append(pinBtn, statusSel, delBtn);
      detailCard.appendChild(adm);
    }

    // Replies
    const replies = Array.isArray(post.replies) ? post.replies : [];
    renderReplies(replies);
  }

  function renderReplies(replies) {
    const request = detailRequest;
    repliesHeading.textContent = `全部回复 (${replies.length})`;
    repliesList.innerHTML = "";
    if (replies.length === 0) {
      const em = document.createElement("div");
      em.className = "fb-empty";
      em.textContent = "还没有回复，欢迎抢沙发交流！";
      repliesList.appendChild(em);
      return;
    }

    replies.forEach((r, idx) => {
      const card = document.createElement("div");
      card.className = "reply-card";

      const head = document.createElement("div");
      head.className = "reply-head";

      const left = document.createElement("div");
      left.className = "reply-author-row";
      const floor = document.createElement("span");
      floor.textContent = `#${idx + 1}`;
      const name = document.createElement("strong");
      name.textContent = r.nickname || "热心网友";
      left.append(floor, name);
      if (r.is_admin) left.appendChild(mkBadge("官方作者", "admin"));
      if (r.reply_to) {
        const at = document.createElement("span");
        at.className = "reply-at";
        at.textContent = `回复 @${r.reply_to}`;
        left.appendChild(at);
      }

      const right = document.createElement("div");
      right.style.display = "inline-flex";
      right.style.alignItems = "center";
      right.style.gap = "8px";
      const tm = document.createElement("span");
      tm.textContent = formatTime(r.created_at);

      const repBtn = document.createElement("button");
      repBtn.type = "button";
      repBtn.className = "reply-mini-btn";
      repBtn.textContent = "回复";
      repBtn.addEventListener("click", () => {
        replyToUser = r.nickname || "热心网友";
        if (replyToNameEl) replyToNameEl.textContent = `@${replyToUser}`;
        if (replyToBanner) replyToBanner.hidden = false;
        replyContentEl?.focus();
      });
      right.append(tm, repBtn);

      if (isAdminLoggedIn()) {
        const delR = document.createElement("button");
        delR.type = "button";
        delR.className = "reply-mini-btn";
        delR.style.color = "#fca5a5";
        delR.textContent = "删除";
        delR.addEventListener("click", async () => {
          if (!confirm("删除这条回复？")) return;
          await fetch("/api/feedback", {
            method: "POST",
            headers: apiHeaders(),
            body: JSON.stringify({ action: "admin_delete_reply", replyId: r.id }),
          });
          if (request === detailRequest) openPostDetail(currentPostId, false);
        });
        right.appendChild(delR);
      }

      head.append(left, right);

      const content = document.createElement("div");
      content.className = "reply-content";
      content.textContent = r.content || "";

      card.append(head, content);
      repliesList.appendChild(card);
    });
  }

  function backToList(pushUrl = true) {
    ++detailRequest;
    if (currentPostId) drafts.set(currentPostId, replyContentEl.value);
    renderedPostId = null;
    currentPostId = null;
    detailView.hidden = true;
    listView.hidden = false;
    if (pushUrl) {
      const u = new URL(window.location.href);
      u.searchParams.delete("post");
      window.history.pushState({}, "", u.toString());
    }
    loadList(false);
  }

  backToListBtn?.addEventListener("click", () => backToList(true));
  copyLinkBtn?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      copyLinkBtn.textContent = "✓ 链接已复制";
      setTimeout(() => { copyLinkBtn.textContent = "🔗 复制帖子链接"; }, 2000);
    } catch {}
  });
  cancelReplyToBtn?.addEventListener("click", () => {
    replyToUser = "";
    if (replyToBanner) replyToBanner.hidden = true;
  });

  // Sidebar Filter & Sort & Search
  sideItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeFilter = btn.dataset.filter || "all";
      sideItems.forEach((b) => b.classList.toggle("active", b === btn));
      if (currentPostId) backToList(true);
      else loadList(false);
    });
  });

  sortBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeSort = btn.dataset.sort || "active";
      sortBtns.forEach((b) => b.classList.toggle("active", b === btn));
      loadList(false);
    });
  });

  let searchTimer = 0;
  searchInput?.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchQuery = searchInput.value.trim();
      loadList(false);
    }, 320);
  });

  loadMoreBtn?.addEventListener("click", () => {
    loadList(true);
  });

  // Submit New Post
  composerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = titleEl?.value.trim() || "";
    const content = contentEl?.value.trim() || "";
    const nickname = nickEl?.value.trim() || "";
    const coverImage = document.getElementById("postCover")?.value.trim() || "";
    const website = document.getElementById("postWebsite")?.value || "";

    if (title.length < 2) {
      postMsgEl.textContent = "请填写至少 2 个字的帖子标题";
      postMsgEl.className = "fb-msg err";
      return;
    }
    if (content.length < 2 || allTplValues.has(content)) {
      postMsgEl.textContent = "请按模板补充具体内容后再发布";
      postMsgEl.className = "fb-msg err";
      return;
    }

    postSubmitBtn.disabled = true;
    postMsgEl.textContent = "正在发布…";
    postMsgEl.className = "fb-msg";

    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({
          action: "post",
          category: selectedCat,
          platform: selectedPlat,
          rating: selectedRating,
          title,
          nickname,
          content,
          coverImage,
          website,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "发布失败，请稍后再试");

      composerForm.reset();
      selectedRating = 5;
      renderStars(5);
      closeComposer();
      if (data.item?.id) {
        openPostDetail(data.item.id, true);
      } else {
        loadList(false);
      }
    } catch (err) {
      postMsgEl.textContent = err?.message || "发布失败";
      postMsgEl.className = "fb-msg err";
    } finally {
      postSubmitBtn.disabled = false;
    }
  });

  // Submit Reply in Detail View
  detailReplyForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const postId = renderedPostId;
    const request = detailRequest;
    if (!postId || postId !== currentPostId || replySubmitBtn.disabled) return;
    const txt = replyContentEl?.value.trim() || "";
    if (txt.length < 2) {
      replyMsgEl.textContent = "请至少输入 2 个字";
      replyMsgEl.className = "fb-msg err";
      return;
    }
    replySubmitBtn.disabled = true;
    replyMsgEl.textContent = "正在发送…";
    replyMsgEl.className = "fb-msg";
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({
          action: "reply",
          postId,
          nickname: replyNickEl?.value.trim() || "",
          replyTo: replyToUser,
          content: txt,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (request !== detailRequest) return;
      if (!res.ok || !data.ok) throw new Error(data.error || "无法确认回复结果");
      if (replyContentEl.value.trim() === txt) replyContentEl.value = "";
      drafts.delete(postId);
      replyToUser = "";
      if (replyToBanner) replyToBanner.hidden = true;
      replyMsgEl.textContent = "回复已发布 ✓";
      replyMsgEl.className = "fb-msg ok";
      openPostDetail(postId, false);
    } catch (err) {
      if (request !== detailRequest) return;
      replyMsgEl.textContent = (err?.message || "回复失败") + "，请先刷新确认是否已经发布。";
      replyMsgEl.className = "fb-msg err";
    } finally {
      if (request === detailRequest) replySubmitBtn.disabled = false;
    }
  });

  // Browser Back/Forward support
  window.addEventListener("popstate", () => {
    const pid = Number(new URLSearchParams(window.location.search).get("post") || 0);
    if (pid > 0) openPostDetail(pid, false);
    else backToList(false);
  });

  // Boot
  refreshAdminBtn();
  const qs = new URLSearchParams(window.location.search);
  const initPost = Number(qs.get("post") || 0);
  const initCat = qs.get("cat");
  if (initPost > 0) {
    openPostDetail(initPost, false);
  } else if (initCat && CAT_LABELS[initCat]) {
    activeFilter = initCat;
    sideItems.forEach((b) => b.classList.toggle("active", b.dataset.filter === initCat));
    loadList(false);
    openComposer(initCat);
  } else {
    loadList(false);
  }
})();
