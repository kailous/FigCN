(function initCommunityForum() {
  const form = document.getElementById("forumForm");
  const feedEl = document.getElementById("forumFeed");
  const statCountEl = document.getElementById("statCount");
  const statAvgEl = document.getElementById("statAvg");
  const msgEl = document.getElementById("postMsg");
  const submitBtn = document.getElementById("postSubmit");
  const ratingRow = document.getElementById("ratingRow");
  const starHintEl = document.getElementById("starHint");

  const catBtns = Array.from(document.querySelectorAll("#catPicker .forum-cat-btn"));
  const platBtns = Array.from(document.querySelectorAll("#platPicker .fb-plat"));
  const starBtns = Array.from(document.querySelectorAll("#starPicker .fb-star"));
  const filterTabs = Array.from(document.querySelectorAll("#filterTabs .forum-tab"));

  if (!form || !feedEl) return;

  const CAT_LABELS = {
    review: "⭐ 使用评价",
    bug: "🐞 Bug 反馈",
    feature: "💡 功能建议",
    help: "🙋 问题求助",
    chat: "💬 经验交流",
  };
  const CAT_TEMPLATES = {
    review: "【使用场景】Figma 官方桌面端 / 网页版\n【最满意的功能】\n【希望改进的地方】",
    bug: "【FigCN 版本】v3.0.1\n【系统版本】如 macOS 15.x / Windows 11\n【是否开启上游代理】是（Clash / Surge 等）/ 否\n【问题描述】\n【复现步骤】\n1. \n2. \n【日志报错（可选）】",
    feature: "【希望新增的功能】\n【使用场景】\n【期望效果】",
    help: "【系统与版本】如 macOS / Windows + FigCN v3.0.1\n【卡在哪一步】安装证书 / 启动代理 / 清理缓存 / 其他\n【目前看到的现象或提示】",
    chat: "【主题】\n【分享内容】",
  };
  const STAR_HINTS = ["", "1 分 · 体验不好", "2 分 · 有待改进", "3 分 · 还可以", "4 分 · 很好用", "5 分 · 非常推荐"];

  const contentEl = document.getElementById("postContent");
  const applyTplBtn = document.getElementById("applyTplBtn");
  const allTplValues = new Set(Object.values(CAT_TEMPLATES).map((s) => s.trim()));

  function syncTemplateForCategory(cat, forceFill) {
    if (!contentEl) return;
    const tpl = CAT_TEMPLATES[cat] || "";
    contentEl.placeholder = tpl;
    const cur = contentEl.value.trim();
    if (forceFill || cur === "" || allTplValues.has(cur)) {
      contentEl.value = tpl;
    }
  }

  applyTplBtn?.addEventListener("click", () => {
    syncTemplateForCategory(selectedCat, true);
    contentEl?.focus();
  });

  let selectedCat = "review";
  let selectedPlat = "macOS";
  let selectedRating = 5;
  let activeFilter = "all";

  function getLikedSet() {
    try {
      return new Set(JSON.parse(localStorage.getItem("figcn_liked_posts") || "[]"));
    } catch {
      return new Set();
    }
  }

  function saveLikedSet(set) {
    try {
      localStorage.setItem("figcn_liked_posts", JSON.stringify(Array.from(set)));
    } catch {}
  }

  function renderStars(val) {
    starBtns.forEach((b) => b.classList.toggle("active", Number(b.dataset.val) <= val));
    if (starHintEl) starHintEl.textContent = STAR_HINTS[val] || "";
  }

  catBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedCat = btn.dataset.cat || "review";
      catBtns.forEach((b) => b.classList.toggle("active", b === btn));
      if (ratingRow) ratingRow.hidden = selectedCat !== "review";
      syncTemplateForCategory(selectedCat, false);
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

  filterTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeFilter = tab.dataset.filter || "all";
      filterTabs.forEach((t) => t.classList.toggle("active", t === tab));
      loadPosts();
    });
  });

  function formatTime(iso) {
    try {
      const d = new Date(iso);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return `${y}-${m}-${day} ${hh}:${mm}`;
    } catch {
      return "";
    }
  }

  function createReplyEl(r) {
    const item = document.createElement("div");
    item.className = "reply-item";
    const meta = document.createElement("div");
    meta.className = "reply-meta";
    const strong = document.createElement("strong");
    strong.textContent = r.nickname || "热心网友";
    const time = document.createElement("span");
    time.textContent = formatTime(r.created_at);
    meta.append(strong, time);

    const body = document.createElement("div");
    body.textContent = r.content || "";
    item.append(meta, body);
    return item;
  }

  function createPostCard(post) {
    const likedSet = getLikedSet();
    const card = document.createElement("article");
    card.className = "post-card";

    // Header
    const top = document.createElement("div");
    top.className = "post-top";

    const meta = document.createElement("div");
    meta.className = "post-meta";

    const author = document.createElement("span");
    author.className = "post-author";
    author.textContent = post.nickname || "匿名设计师";

    const catKey = CAT_LABELS[post.category] ? post.category : "review";
    const catBadge = document.createElement("span");
    catBadge.className = `post-badge cat-${catKey}`;
    catBadge.textContent = CAT_LABELS[catKey];

    const platBadge = document.createElement("span");
    platBadge.className = "post-badge";
    platBadge.textContent = post.platform || "macOS";

    meta.append(author, catBadge, platBadge);
    top.appendChild(meta);

    if (catKey === "review") {
      const stars = document.createElement("div");
      stars.className = "fb-card-stars";
      const r = Math.max(1, Math.min(5, Number(post.rating) || 5));
      stars.textContent = "★".repeat(r) + "☆".repeat(5 - r);
      top.appendChild(stars);
    }

    // Body
    const body = document.createElement("div");
    body.className = "post-body";
    body.textContent = post.content || "";

    // Actions
    const actions = document.createElement("div");
    actions.className = "post-actions";

    const dateEl = document.createElement("span");
    dateEl.className = "fb-card-date";
    dateEl.textContent = formatTime(post.created_at);

    const btns = document.createElement("div");
    btns.className = "post-action-btns";

    const likeBtn = document.createElement("button");
    likeBtn.type = "button";
    likeBtn.className = "act-btn" + (likedSet.has(post.id) ? " liked" : "");
    let likeCount = Number(post.likes) || 0;
    likeBtn.textContent = `👍 ${likeCount}`;
    likeBtn.addEventListener("click", async () => {
      const set = getLikedSet();
      if (set.has(post.id)) return;
      set.add(post.id);
      saveLikedSet(set);
      likeCount += 1;
      likeBtn.classList.add("liked");
      likeBtn.textContent = `👍 ${likeCount}`;
      try {
        await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "like", postId: post.id }),
        });
      } catch {}
    });

    const replies = Array.isArray(post.replies) ? post.replies : [];
    const replyToggle = document.createElement("button");
    replyToggle.type = "button";
    replyToggle.className = "act-btn";
    replyToggle.textContent = `💬 回复 (${replies.length})`;

    btns.append(likeBtn, replyToggle);
    actions.append(dateEl, btns);

    // Replies container
    const repliesBox = document.createElement("div");
    repliesBox.className = "replies-box";
    repliesBox.hidden = replies.length === 0;

    const repliesList = document.createElement("div");
    replies.forEach((r) => repliesList.appendChild(createReplyEl(r)));

    const replyForm = document.createElement("form");
    replyForm.className = "reply-form";
    const nickIn = document.createElement("input");
    nickIn.className = "reply-nick";
    nickIn.type = "text";
    nickIn.maxLength = 24;
    nickIn.placeholder = "昵称（选填）";
    const textIn = document.createElement("input");
    textIn.className = "reply-text";
    textIn.type = "text";
    textIn.maxLength = 300;
    textIn.required = true;
    textIn.placeholder = "写下你的回复…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "reply-send";
    sendBtn.textContent = "回复";

    replyForm.append(nickIn, textIn, sendBtn);
    repliesBox.append(repliesList, replyForm);

    replyToggle.addEventListener("click", () => {
      repliesBox.hidden = !repliesBox.hidden;
      if (!repliesBox.hidden) textIn.focus();
    });

    replyForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const txt = textIn.value.trim();
      if (txt.length < 2) return;
      sendBtn.disabled = true;
      try {
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "reply",
            postId: post.id,
            nickname: nickIn.value.trim(),
            content: txt,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "回复失败");
        if (data.reply) {
          repliesList.appendChild(createReplyEl(data.reply));
          replies.push(data.reply);
          replyToggle.textContent = `💬 回复 (${replies.length})`;
          textIn.value = "";
        }
      } catch (err) {
        alert(err?.message || "回复失败，请稍后再试");
      } finally {
        sendBtn.disabled = false;
      }
    });

    card.append(top, body, actions, repliesBox);
    return card;
  }

  function updateStats(count, avg) {
    if (statCountEl) statCountEl.textContent = String(count || 0);
    if (statAvgEl) statAvgEl.textContent = avg > 0 ? `${Number(avg).toFixed(1)} ★` : "—";
  }

  async function loadPosts() {
    feedEl.innerHTML = '<div class="fb-empty">正在加载社区帖子…</div>';
    try {
      const url = activeFilter === "all" ? "/api/feedback" : `/api/feedback?category=${encodeURIComponent(activeFilter)}`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("load failed");
      const data = await res.json();
      updateStats(data.count || 0, data.avgRating || 0);

      feedEl.innerHTML = "";
      if (!data.configured) {
        const box = document.createElement("div");
        box.className = "fb-empty";
        box.textContent = "社区数据库尚未配置，配置 DATABASE_URL 并重新部署后即可正常发帖交流。";
        feedEl.appendChild(box);
        return;
      }
      if (!Array.isArray(data.items) || data.items.length === 0) {
        const box = document.createElement("div");
        box.className = "fb-empty";
        box.textContent = "该板块还没有帖子，欢迎发出第一条真实反馈 ✨";
        feedEl.appendChild(box);
        return;
      }
      data.items.forEach((p) => feedEl.appendChild(createPostCard(p)));
    } catch {
      feedEl.innerHTML = '<div class="fb-empty">加载失败，请稍后刷新重试。</div>';
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nickname = document.getElementById("postNick")?.value.trim() || "";
    const content = document.getElementById("postContent")?.value.trim() || "";
    const website = document.getElementById("postWebsite")?.value || "";

    if (content.length < 2 || allTplValues.has(content)) {
      msgEl.textContent = "请按模板补充具体内容后再发布";
      msgEl.className = "fb-msg err";
      return;
    }

    submitBtn.disabled = true;
    msgEl.textContent = "正在发布…";
    msgEl.className = "fb-msg";

    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "post",
          category: selectedCat,
          platform: selectedPlat,
          rating: selectedRating,
          nickname,
          content,
          website,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "发布失败，请稍后再试");

      msgEl.textContent = "发布成功！感谢你的分享 ✓";
      msgEl.className = "fb-msg ok";
      form.reset();
      selectedRating = 5;
      renderStars(5);
      syncTemplateForCategory(selectedCat, true);

      if (data.item && (activeFilter === "all" || activeFilter === selectedCat)) {
        const empty = feedEl.querySelector(".fb-empty");
        if (empty) empty.remove();
        feedEl.prepend(createPostCard(data.item));
        updateStats(data.count || 1, data.avgRating || 5);
      } else {
        loadPosts();
      }
    } catch (err) {
      msgEl.textContent = err?.message || "发布失败，请稍后再试";
      msgEl.className = "fb-msg err";
    } finally {
      submitBtn.disabled = false;
    }
  });

  const initCat = new URLSearchParams(window.location.search).get("cat");
  if (initCat && CAT_LABELS[initCat]) {
    selectedCat = initCat;
    catBtns.forEach((b) => b.classList.toggle("active", b.dataset.cat === initCat));
    if (ratingRow) ratingRow.hidden = selectedCat !== "review";
  }
  syncTemplateForCategory(selectedCat, true);

  loadPosts();
})();
