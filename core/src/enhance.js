(() => {
  if (window.__FIGCN_ENHANCE_LOADED__) return;
  window.__FIGCN_ENHANCE_LOADED__ = true;

  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const CONFIG_URL = '/__figcn__/rules.json';
  const STATE_URL = '/__figcn__/state.json';

  let flags = { font_picker: false, ui3_toolbar: false };
  let rules = null;
  let userState = { favorite_fonts: [], ui3_dock: 'bottom', ui3_collapsed: false };

  async function loadConfigAndState() {
    try {
      const [cfgResp, stateResp] = await Promise.all([
        fetch(CONFIG_URL, { cache: 'no-store' }),
        fetch(STATE_URL, { cache: 'no-store' }).catch(() => null),
      ]);
      if (!cfgResp || !cfgResp.ok) return;
      const cfg = await cfgResp.json();
      flags = cfg.flags || flags;
      rules = cfg.rules || null;

      if (stateResp && stateResp.ok) {
        const s = await stateResp.json();
        if (s && typeof s === 'object') {
          userState = Object.assign(userState, s);
        }
      }
      bootstrap();
    } catch (e) {
      // 静默失败，绝不影响 Figma 原生运行
    }
  }

  let saveTimer = null;
  function persistState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fetch(STATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(userState),
      }).catch(() => {});
    }, 250);
  }

  function injectBaseStyles() {
    if (document.getElementById('figcn-enhance-style')) return;
    const style = document.createElement('style');
    style.id = 'figcn-enhance-style';
    style.textContent = `
      .figcn-font-star {
        margin-left: auto;
        padding: 0 6px 0 4px;
        font-size: 12px;
        line-height: 1;
        cursor: pointer;
        opacity: 0;
        user-select: none;
        flex-shrink: 0;
        transition: opacity 0.1s;
      }
      [data-figcn-decorated="1"]:hover .figcn-font-star {
        opacity: 0.55;
      }
      .figcn-font-star:hover,
      .figcn-font-star.is-fav {
        opacity: 1 !important;
        color: #f5b942;
      }
      #figcn-font-tooltip {
        position: fixed;
        z-index: 100001;
        pointer-events: none;
        display: none;
        padding: 6px 10px;
        border-radius: 7px;
        background: rgba(30, 30, 30, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
        color: #f5f5f5;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        white-space: nowrap;
      }
      #figcn-font-tooltip .figcn-tt-zh {
        font-size: 12.5px;
        font-weight: 500;
        line-height: 1.35;
      }
      #figcn-font-tooltip .figcn-tt-en {
        font-size: 10.5px;
        opacity: 0.6;
        line-height: 1.3;
        margin-top: 1px;
      }
      #figcn-fav-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
        width: 100%;
        box-sizing: border-box;
        padding: 6px 10px;
        border-bottom: 1px solid rgba(128, 128, 128, 0.22);
        background: rgba(128, 128, 128, 0.06);
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        flex-shrink: 0;
      }
      #figcn-fav-bar .figcn-fav-chip {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 2px 7px;
        border-radius: 5px;
        font-size: 11px;
        line-height: 1.4;
        white-space: nowrap;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        border: 1px solid rgba(128, 128, 128, 0.28);
        background: rgba(128, 128, 128, 0.14);
        color: inherit;
        transition: background 0.12s;
      }
      #figcn-fav-bar .figcn-fav-chip:hover {
        background: rgba(13, 153, 255, 0.28);
        border-color: rgba(13, 153, 255, 0.6);
      }
      #figcn-font-search-results {
        position: fixed;
        z-index: 100005;
        display: none;
        flex-direction: column;
        gap: 2px;
        box-sizing: border-box;
        padding: 6px;
        max-height: 240px;
        overflow-y: auto;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(32, 32, 32, 0.98);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48);
        color: #f2f2f2;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      #figcn-font-search-results.is-open {
        display: flex;
      }
      #figcn-font-search-results .figcn-fs-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10px;
        opacity: 0.65;
        padding: 0 2px 3px;
      }
      #figcn-font-search-results .figcn-fs-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 4px 7px;
        border-radius: 5px;
        cursor: pointer;
        font-size: 11.5px;
        line-height: 1.3;
        transition: background 0.1s;
      }
      #figcn-font-search-results .figcn-fs-item:hover,
      #figcn-font-search-results .figcn-fs-item.is-active {
        background: rgba(13, 153, 255, 0.28);
      }
      #figcn-font-search-results .figcn-fs-zh {
        font-weight: 500;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #figcn-font-search-results .figcn-fs-en {
        font-size: 10px;
        opacity: 0.65;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex-shrink: 0;
        max-width: 48%;
      }
      #figcn-ui3-bar {
        position: fixed;
        left: 50%;
        transform: translateX(-50%);
        z-index: 99999;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 4px 5px;
        border-radius: 12px;
        background: rgba(44, 44, 44, 0.94);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(255, 255, 255, 0.1);
        box-shadow: 0 6px 22px rgba(0, 0, 0, 0.32);
        color: #e8e8e8;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        user-select: none;
      }
      #figcn-ui3-bar.dock-top { top: 52px; }
      #figcn-ui3-bar.dock-bottom { bottom: 68px; }
      #figcn-ui3-bar button {
        all: unset;
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: 7px;
        cursor: pointer;
        color: #e2e2e2;
        transition: background 0.12s, color 0.12s;
      }
      #figcn-ui3-bar button:hover {
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
      }
      #figcn-ui3-bar button:active {
        background: rgba(13, 153, 255, 0.38);
      }
      #figcn-ui3-bar button svg {
        width: 16px;
        height: 16px;
        display: block;
      }
      #figcn-ui3-bar button.figcn-bar-expand {
        width: auto;
        padding: 0 8px;
        gap: 4px;
        font-size: 11px;
      }
      #figcn-ui3-bar .figcn-bar-sep {
        width: 1px;
        height: 16px;
        background: rgba(255, 255, 255, 0.12);
        margin: 0 3px;
      }
      #figcn-ui3-bar .figcn-bar-ctrl {
        width: 24px;
        height: 28px;
        opacity: 0.6;
      }
      #figcn-ui3-bar .figcn-bar-ctrl:hover {
        opacity: 1;
      }
      #figcn-ui3-bar .figcn-bar-ctrl svg {
        width: 14px;
        height: 14px;
      }
      #figcn-ui3-bar button[data-tip]::after {
        content: attr(data-tip);
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        padding: 4px 8px;
        border-radius: 6px;
        background: rgba(24, 24, 24, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
        color: #f3f3f3;
        font-size: 11px;
        line-height: 1.25;
        white-space: nowrap;
        pointer-events: none;
        opacity: 0;
        transition: opacity 0.12s;
        z-index: 100000;
      }
      #figcn-ui3-bar.dock-bottom button[data-tip]::after {
        bottom: calc(100% + 8px);
      }
      #figcn-ui3-bar.dock-top button[data-tip]::after {
        top: calc(100% + 8px);
      }
      #figcn-ui3-bar button[data-tip]:hover::after {
        opacity: 1;
      }
    `;
    const remotePatches = Array.isArray(rules && rules.css_patches)
      ? rules.css_patches.filter((s) => typeof s === 'string').join('\n')
      : '';
    style.textContent = style.textContent + '\n' + remotePatches;
    (document.head || document.documentElement).appendChild(style);
  }

  // ==================== 1. 中文字体选择器增强（中文名显示 + 中文/拼音搜索候选 + 收藏） ====================
  function initFontPickerEnhancer() {
    const aliases = (rules && rules.fonts && rules.fonts.aliases) || {};
    const pinyinMap = (rules && rules.fonts && rules.fonts.pinyin) || {};
    const domCfg = (rules && rules.dom_selectors && rules.dom_selectors.font_picker) || {};
    const dropdownSelectors = domCfg.dropdown_containers || [];
    const optionSelectors = domCfg.option_items || ["[role='option']"];
    const searchInputSelectors = domCfg.search_inputs || ["input[type='search']", "input[type='text']"];

    const lowerAliasMap = new Map();
    const fontSearchIndex = [];
    for (const [en, zh] of Object.entries(aliases)) {
      const enLower = en.toLowerCase();
      const zhLower = zh.toLowerCase();
      const pyLower = String(pinyinMap[en] || '').toLowerCase();
      lowerAliasMap.set(enLower, { en, zh });
      fontSearchIndex.push({ en, zh, enLower, zhLower, pyLower });
    }

    function lookupChineseAlias(rawText) {
      const cleaned = (rawText || '').trim();
      if (!cleaned) return null;
      const exact = lowerAliasMap.get(cleaned.toLowerCase());
      if (exact) return exact;
      const lower = cleaned.toLowerCase();
      for (const [enLower, info] of lowerAliasMap.entries()) {
        if (
          lower.startsWith(enLower) &&
          (lower.length === enLower.length || lower[enLower.length] === ' ' || lower[enLower.length] === '-')
        ) {
          return info;
        }
      }
      return null;
    }

    function isFavorite(fontName) {
      return Array.isArray(userState.favorite_fonts) && userState.favorite_fonts.includes(fontName);
    }

    function toggleFavorite(fontName) {
      if (!Array.isArray(userState.favorite_fonts)) userState.favorite_fonts = [];
      const idx = userState.favorite_fonts.indexOf(fontName);
      if (idx >= 0) userState.favorite_fonts.splice(idx, 1);
      else userState.favorite_fonts.unshift(fontName);
      persistState();
    }

    function setNativeInputValue(input, value) {
      const proto = Object.getPrototypeOf(input);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, value);
      else input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function findSearchInput(root) {
      for (const sel of searchInputSelectors) {
        try {
          const el = root.querySelector(sel);
          if (el && el.offsetParent !== null) return el;
        } catch {}
      }
      return null;
    }

    function countOptionItems(root) {
      let count = 0;
      for (const sel of optionSelectors) {
        try {
          count += root.querySelectorAll(sel).length;
        } catch {}
      }
      return count;
    }

    /**
     * 精准定位唯一一个正在打开的字体选择弹窗：
     * 必须同时满足：可见 + 宽高合理（弹窗尺寸）+ 内含搜索输入框 + 内含字体选项列表；
     * 若有嵌套匹配，仅保留最外层或最贴合弹窗尺寸的单个节点，杜绝重复注入。
     */
    function findActiveFontPickerPopup() {
      const candidates = new Set();

      // 1. 先按外置规则选择器查找
      for (const sel of dropdownSelectors) {
        try {
          document.querySelectorAll(sel).forEach((el) => candidates.add(el));
        } catch {}
      }

      // 2. 兜底：从包含 font_picker 类名的元素向上找弹窗容器
      if (candidates.size === 0) {
        try {
          document.querySelectorAll("[class*='font_picker']").forEach((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width >= 180 && rect.width <= 460 && rect.height >= 220) {
              candidates.add(el);
            }
          });
        } catch {}
      }

      const valid = [];
      for (const el of candidates) {
        if (el.offsetParent === null) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 180 || rect.width > 480 || rect.height < 120) continue;
        const input = findSearchInput(el);
        if (!input) continue;
        // 注意：当用户输入中文搜字体时，Figma 原生过滤结果可能为 0 条，
        // 不能因 option 数量 < 2 就判定弹窗已关闭，否则会立刻销毁中文搜索候选面板！
        const hasSearchVal = (input.value || '').trim().length > 0;
        const isFocused = document.activeElement === input;
        if (!hasSearchVal && !isFocused && countOptionItems(el) < 1) continue;
        valid.push({ el, area: rect.width * rect.height });
      }

      if (valid.length === 0) return null;
      // 去重嵌套：如果 A 包含 B，保留更贴近弹窗本体的节点（面积最小且同时含搜索框与选项列表）
      valid.sort((a, b) => a.area - b.area);
      return valid[0].el;
    }

    let activeFontSearchIdx = 0;
    let currentFontCandidates = [];

    function searchChineseFonts(rawQuery) {
      const q = (rawQuery || '').trim().toLowerCase();
      if (!q) return [];
      const hasCjk = /[\u4e00-\u9fff]/.test(q);
      // 仅在输入中文，或输入 >=2 位纯字母且命中拼音词典时弹出中文搜索候选，避免干扰普通英文字体搜索
      if (!hasCjk && (!/^[a-z0-9\s-]{2,}$/.test(q))) return [];

      const scored = [];
      for (const item of fontSearchIndex) {
        let score = 0;
        if (hasCjk) {
          if (item.zhLower === q) score = 100;
          else if (item.zhLower.startsWith(q)) score = 85;
          else if (item.zhLower.includes(q)) score = 70;
        } else {
          if (item.pyLower) {
            const tokens = item.pyLower.split(/\s+/);
            if (tokens.includes(q)) score = 95;
            else if (tokens.some((t) => t.startsWith(q))) score = 80;
            else if (item.pyLower.includes(q)) score = 60;
          }
        }
        if (score > 0) {
          scored.push({ item, score });
        }
      }

      scored.sort((a, b) => b.score - a.score || a.item.zh.length - b.item.zh.length);
      const seen = new Set();
      const out = [];
      for (const entry of scored) {
        if (seen.has(entry.item.en)) continue;
        seen.add(entry.item.en);
        out.push(entry.item);
        if (out.length >= 8) break;
      }
      return out;
    }

    function hideFontSearchResults() {
      currentFontCandidates = [];
      activeFontSearchIdx = 0;
      const box = document.getElementById('figcn-font-search-results');
      if (box) {
        box.classList.remove('is-open');
        box.innerHTML = '';
      }
    }

    function applyFontCandidate(searchInput, candidate) {
      if (!searchInput || !candidate) return;
      searchInput.dataset.figcnSkipSearchOnce = '1';
      searchInput.focus();
      setNativeInputValue(searchInput, candidate.en);
      hideFontSearchResults();
    }

    function renderFontSearchResults(popup, searchInput, query) {
      const matches = searchChineseFonts(query);
      let box = document.getElementById('figcn-font-search-results');
      if (matches.length === 0 || !searchInput || searchInput.offsetParent === null) {
        hideFontSearchResults();
        return;
      }

      if (!box) {
        box = document.createElement('div');
        box.id = 'figcn-font-search-results';
        document.body.appendChild(box);
      }

      currentFontCandidates = matches;
      if (activeFontSearchIdx >= matches.length) activeFontSearchIdx = 0;

      box.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'figcn-fs-head';
      head.innerHTML = `<span>中文字体搜索（${matches.length}）</span><span>↑↓ / 回车选择</span>`;
      box.appendChild(head);

      matches.forEach((cand, idx) => {
        const row = document.createElement('div');
        row.className = 'figcn-fs-item' + (idx === activeFontSearchIdx ? ' is-active' : '');
        const zhSpan = document.createElement('span');
        zhSpan.className = 'figcn-fs-zh';
        zhSpan.textContent = cand.zh;
        const enSpan = document.createElement('span');
        enSpan.className = 'figcn-fs-en';
        enSpan.textContent = cand.en;
        row.appendChild(zhSpan);
        row.appendChild(enSpan);
        row.addEventListener('mouseenter', () => {
          activeFontSearchIdx = idx;
          box.querySelectorAll('.figcn-fs-item').forEach((n, i) => {
            n.classList.toggle('is-active', i === idx);
          });
        });
        row.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          applyFontCandidate(searchInput, cand);
        });
        box.appendChild(row);
      });

      const ir = searchInput.getBoundingClientRect();
      const pr = popup && popup.getBoundingClientRect ? popup.getBoundingClientRect() : ir;
      const width = Math.max(210, Math.min(320, Math.round(Math.max(ir.width, pr.width - 16))));
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, Math.round(pr.left + (pr.width - width) / 2)));
      const top = Math.min(window.innerHeight - 160, Math.round(ir.bottom + 6));
      box.style.width = `${width}px`;
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.classList.add('is-open');
    }

    function attachChineseSearch(popup, searchInput) {
      if (!searchInput || searchInput.dataset.figcnZhBound) return;
      searchInput.dataset.figcnZhBound = '1';

      let composing = false;
      const onQueryUpdate = () => {
        if (searchInput.dataset.figcnSkipSearchOnce === '1') {
          delete searchInput.dataset.figcnSkipSearchOnce;
          return;
        }
        const activePopup = findActiveFontPickerPopup() || popup;
        renderFontSearchResults(activePopup, searchInput, searchInput.value);
      };

      searchInput.addEventListener('compositionstart', () => { composing = true; });
      searchInput.addEventListener('compositionend', () => {
        composing = false;
        onQueryUpdate();
      });
      searchInput.addEventListener('input', () => {
        if (!composing) onQueryUpdate();
      });
      searchInput.addEventListener('keydown', (e) => {
        if (!currentFontCandidates.length) return;
        const box = document.getElementById('figcn-font-search-results');
        if (!box || !box.classList.contains('is-open')) return;

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          activeFontSearchIdx = (activeFontSearchIdx + 1) % currentFontCandidates.length;
          box.querySelectorAll('.figcn-fs-item').forEach((n, i) => {
            n.classList.toggle('is-active', i === activeFontSearchIdx);
          });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          activeFontSearchIdx = (activeFontSearchIdx - 1 + currentFontCandidates.length) % currentFontCandidates.length;
          box.querySelectorAll('.figcn-fs-item').forEach((n, i) => {
            n.classList.toggle('is-active', i === activeFontSearchIdx);
          });
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          applyFontCandidate(searchInput, currentFontCandidates[activeFontSearchIdx] || currentFontCandidates[0]);
        } else if (e.key === 'Escape') {
          hideFontSearchResults();
        }
      }, true);
    }

    /**
     * 找到适合插入收藏条的全宽纵向容器锚点：
     * 从 searchInput 向上找到 popup 的直接纵向子块，插在该块之后，确保收藏条独占一整行、不会挤进横向 flex。
     */
    function findFavBarAnchor(popup, searchInput) {
      let cur = searchInput;
      while (cur && cur.parentElement && cur.parentElement !== popup) {
        const parent = cur.parentElement;
        const style = getComputedStyle(parent);
        const isColumnFlex =
          style.display === 'block' ||
          (style.display.includes('flex') && style.flexDirection.startsWith('column'));
        const curWidth = cur.getBoundingClientRect().width;
        const popupWidth = popup.getBoundingClientRect().width;
        if (isColumnFlex && curWidth >= popupWidth * 0.75) {
          return { parent, afterEl: cur };
        }
        cur = parent;
      }
      return { parent: popup, afterEl: cur && cur.parentElement === popup ? cur : null };
    }

    function renderFavBar(popup, searchInput) {
      const favs = userState.favorite_fonts || [];
      let bar = document.getElementById('figcn-fav-bar');

      // 如果收藏为空，直接移除
      if (favs.length === 0) {
        if (bar) bar.remove();
        return;
      }

      // 如果已有收藏条但不在当前 popup 内，移走重建
      if (bar && !popup.contains(bar)) {
        bar.remove();
        bar = null;
      }

      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'figcn-fav-bar';
        const anchor = findFavBarAnchor(popup, searchInput);
        if (anchor.afterEl) {
          anchor.afterEl.insertAdjacentElement('afterend', bar);
        } else {
          anchor.parent.prepend(bar);
        }
      }

      const key = favs.join('|');
      if (bar.dataset.key === key) return;
      bar.dataset.key = key;
      bar.innerHTML = '';

      for (const fontName of favs.slice(0, 10)) {
        const info = lookupChineseAlias(fontName);
        const chip = document.createElement('span');
        chip.className = 'figcn-fav-chip';
        chip.title = fontName;
        chip.textContent = info ? `★ ${info.zh}` : `★ ${fontName}`;
        chip.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (searchInput) {
            searchInput.focus();
            setNativeInputValue(searchInput, fontName);
          }
        });
        bar.appendChild(chip);
      }
    }

    function getFontTooltip() {
      let tt = document.getElementById('figcn-font-tooltip');
      if (!tt) {
        tt = document.createElement('div');
        tt.id = 'figcn-font-tooltip';
        tt.innerHTML = '<div class="figcn-tt-zh"></div><div class="figcn-tt-en"></div>';
        document.body.appendChild(tt);
      }
      return tt;
    }

    function showFontTooltip(item, popup, zhName, enName) {
      const tt = getFontTooltip();
      tt.querySelector('.figcn-tt-zh').textContent = zhName;
      tt.querySelector('.figcn-tt-en').textContent = enName;
      tt.style.display = 'block';

      const itemRect = item.getBoundingClientRect();
      const popupRect = popup.getBoundingClientRect();
      const ttRect = tt.getBoundingClientRect();

      // 优先贴在字体弹窗左侧，避免遮挡字体列表；左侧空间不足时放到右侧
      let left = popupRect.left - ttRect.width - 8;
      if (left < 8) {
        left = popupRect.right + 8;
      }
      let top = itemRect.top + (itemRect.height - ttRect.height) / 2;
      top = Math.max(8, Math.min(window.innerHeight - ttRect.height - 8, top));

      tt.style.left = `${Math.round(left)}px`;
      tt.style.top = `${Math.round(top)}px`;
    }

    function hideFontTooltip() {
      const tt = document.getElementById('figcn-font-tooltip');
      if (tt) tt.style.display = 'none';
    }

    function fixHeaderWrap(popup) {
      // 字体弹窗的标题栏通常在 font_picker 外层 1~3 级的 modal 容器内，向上找到弹窗根容器再定位标题
      let modal = popup;
      for (let i = 0; i < 4 && modal.parentElement && modal.parentElement !== document.body; i++) {
        const pr = modal.parentElement.getBoundingClientRect();
        if (pr.width > 0 && pr.width <= 520 && pr.height >= 240) {
          modal = modal.parentElement;
        } else {
          break;
        }
      }

      const modalTop = modal.getBoundingClientRect().top;
      const walker = document.createTreeWalker(modal, NodeFilter.SHOW_ELEMENT);
      let el;
      while ((el = walker.nextNode())) {
        if (el.dataset.figcnNoWrap) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height === 0 || rect.top - modalTop > 60) continue;
        const txt = (el.textContent || '').trim();
        if ((txt === '字体' || txt === 'Font') && el.children.length === 0) {
          el.style.width = '100%';
          el.style.whiteSpace = 'nowrap';
          el.style.wordBreak = 'keep-all';
          el.style.flex = '1 1 auto';
          el.style.minWidth = 'max-content';
          el.dataset.figcnNoWrap = '1';
          if (el.parentElement && el.parentElement !== modal) {
            el.parentElement.style.minWidth = 'max-content';
            el.parentElement.style.whiteSpace = 'nowrap';
          }
        }
      }
    }

    function decorateFontPopup(popup) {
      fixHeaderWrap(popup);
      const searchInput = findSearchInput(popup);
      if (searchInput) {
        attachChineseSearch(popup, searchInput);
        renderFavBar(popup, searchInput);
      }

      const items = new Set();
      for (const sel of optionSelectors) {
        try {
          popup.querySelectorAll(sel).forEach((el) => items.add(el));
        } catch {}
      }

      items.forEach((item) => {
        if (item.dataset.figcnDecorated) return;
        if (item.closest('#figcn-fav-bar')) return;

        const rawText = (item.getAttribute('data-value') || item.textContent || '').trim();
        if (!rawText || rawText.length > 60) return;

        const info = lookupChineseAlias(rawText);
        if (info && !rawText.includes(info.zh)) {
          // 移除原生英文 title 气泡，改用整洁的中文悬浮气泡窗
          if (item.hasAttribute('title')) {
            item.removeAttribute('title');
          }
          item.addEventListener('mouseenter', () => {
            showFontTooltip(item, popup, info.zh, rawText);
          });
          item.addEventListener('mouseleave', hideFontTooltip);
        }

        const star = document.createElement('span');
        star.className = 'figcn-font-star' + (isFavorite(rawText) ? ' is-fav' : '');
        star.textContent = isFavorite(rawText) ? '★' : '☆';
        star.title = isFavorite(rawText) ? '取消收藏字体' : '收藏常用字体';
        star.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleFavorite(rawText);
          const nowFav = isFavorite(rawText);
          star.className = 'figcn-font-star' + (nowFav ? ' is-fav' : '');
          star.textContent = nowFav ? '★' : '☆';
          if (searchInput) renderFavBar(popup, searchInput);
        });
        item.appendChild(star);
        item.dataset.figcnDecorated = '1';
      });
    }

    let rafPending = false;
    function scheduleScan() {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        const popup = findActiveFontPickerPopup();
        if (popup) {
          decorateFontPopup(popup);
        } else {
          hideFontTooltip();
          hideFontSearchResults();
          const stale = document.getElementById('figcn-fav-bar');
          if (stale) stale.remove();
        }
      });
    }

    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    });

    // 兜底监听：即便 Figma UI3 改了外层容器类名，只要光标在字体选择器的输入框内输入中文/拼音，依然立即弹出候选
    const handleGlobalFontInput = (e) => {
      const target = e.target;
      if (!target || target.tagName !== 'INPUT') return;
      const fontContainer =
        target.closest("[class*='font_picker'], [class*='fontPicker'], [data-testid*='font']");
      if (!fontContainer) return;
      attachChineseSearch(fontContainer, target);
      if (e.type === 'input' && e.isComposing) return;
      if (target.dataset.figcnSkipSearchOnce === '1') {
        delete target.dataset.figcnSkipSearchOnce;
        return;
      }
      renderFontSearchResults(fontContainer, target, target.value);
    };
    document.addEventListener('input', handleGlobalFontInput, true);
    document.addEventListener('compositionend', handleGlobalFontInput, true);
    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('#figcn-font-search-results') && !e.target.closest("[class*='font_picker'], [class*='fontPicker'], [data-testid*='font']")) {
        hideFontSearchResults();
      }
    }, true);

    scheduleScan();
  }

  // ==================== 2. UI3 悬浮快捷操作栏（Figma 风格图标 + 官方快捷键派发） ====================
  const UI3_ICONS = {
    // 4-diamond Figma Component icon
    component: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><path d="M8 1.8L10.3 4.1L8 6.4L5.7 4.1L8 1.8Z"/><path d="M8 9.6L10.3 11.9L8 14.2L5.7 11.9L8 9.6Z"/><path d="M4.1 5.7L6.4 8L4.1 10.3L1.8 8L4.1 5.7Z"/><path d="M11.9 5.7L14.2 8L11.9 10.3L9.6 8L11.9 5.7Z"/></svg>',
    // Broken diamond Detach Instance icon
    detach: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2L13.8 8L8 13.8L2.2 8L8 2.2Z" stroke-dasharray="2.6 2.2"/><path d="M6.2 6.2L9.8 9.8M9.8 6.2L6.2 9.8"/></svg>',
    // Figma Mask crescent-circle icon
    mask: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5A5.5 5.5 0 0 1 8 13.5V2.5Z" fill="currentColor" stroke="none"/></svg>',
    // Swap fill & stroke icon
    swap: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.2" width="5.2" height="5.2" rx="1" fill="currentColor" stroke="none"/><rect x="8.6" y="8.6" width="5.2" height="5.2" rx="1"/><path d="M10.5 3.5H13V6"/><path d="M5.5 12.5H3V10"/></svg>',
    // Flatten selection icon
    flatten: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9.5L8 12.3L13 9.5"/><path d="M8 2.5V8.5"/><path d="M5.6 6.3L8 8.7L10.4 6.3"/></svg>',
    // Auto layout icon
    autolayout: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2"/><rect x="4.6" y="4.8" width="2.5" height="6.4" rx="0.6" fill="currentColor" stroke="none"/><rect x="8.9" y="4.8" width="2.5" height="4.2" rx="0.6" fill="currentColor" stroke="none"/></svg>',
    // Outline stroke icon
    outline: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><rect x="5.5" y="5.5" width="5" height="5" rx="0.8"/></svg>',
    dockTop: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3.5H13"/><path d="M8 12.5V6"/><path d="M5.2 8.6L8 5.8L10.8 8.6"/></svg>',
    dockBottom: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12.5H13"/><path d="M8 3.5V10"/><path d="M5.2 7.4L8 10.2L10.8 7.4"/></svg>',
    collapse: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4 8H12"/></svg>',
    bolt: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M9.2 1.8L3.8 8.8H7.8L6.8 14.2L12.2 7.2H8.2L9.2 1.8Z"/></svg>',
  };

  function initUi3Toolbar() {
    const cfg = (rules && rules.dom_selectors && rules.dom_selectors.ui3_toolbar) || {};
    const prefixes = cfg.editor_path_prefixes || ['/design/', '/file/', '/board/', '/slides/'];
    const actions = cfg.actions || [];
    if (!actions.length) return;

    function isEditorPage() {
      const p = location.pathname || '';
      return prefixes.some((pre) => p.startsWith(pre));
    }

    function dispatchShortcut(sc) {
      const target = document.querySelector('canvas') || document.activeElement || document.body;
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
      const metaKey = sc.metaOnMac !== undefined
        ? (isMac ? !!sc.metaOnMac : false)
        : (isMac ? !!sc.metaOrCtrl : false);
      const ctrlKey = sc.ctrlOnMac !== undefined || sc.ctrlOnWin !== undefined
        ? (isMac ? !!sc.ctrlOnMac : !!sc.ctrlOnWin)
        : (!isMac ? !!sc.metaOrCtrl : false);
      const altKey = sc.altOnWin !== undefined
        ? (isMac ? !!sc.alt : !!sc.altOnWin)
        : !!sc.alt;
      const shiftKey = !!sc.shift;

      const evInit = {
        key: sc.key,
        code: sc.code,
        metaKey,
        ctrlKey,
        altKey,
        shiftKey,
        bubbles: true,
        cancelable: true,
      };
      target.dispatchEvent(new KeyboardEvent('keydown', evInit));
      target.dispatchEvent(new KeyboardEvent('keyup', evInit));
    }

    function renderBar() {
      const existing = document.getElementById('figcn-ui3-bar');
      if (!isEditorPage()) {
        if (existing) existing.remove();
        return;
      }
      if (existing) return;

      const bar = document.createElement('div');
      bar.id = 'figcn-ui3-bar';
      bar.className = userState.ui3_dock === 'top' ? 'dock-top' : 'dock-bottom';

      function rebuildInner() {
        bar.innerHTML = '';
        if (userState.ui3_collapsed) {
          const expandBtn = document.createElement('button');
          expandBtn.className = 'figcn-bar-expand';
          expandBtn.innerHTML = `${UI3_ICONS.bolt}<span>FigCN</span>`;
          expandBtn.setAttribute('data-tip', '展开 UI3 快捷操作栏');
          expandBtn.onclick = () => {
            userState.ui3_collapsed = false;
            persistState();
            rebuildInner();
          };
          bar.appendChild(expandBtn);
          return;
        }

        for (const act of actions) {
          const btn = document.createElement('button');
          const svg = (act.svg && act.svg.startsWith('<svg'))
            ? act.svg
            : (UI3_ICONS[act.icon] || UI3_ICONS[act.id] || '');
          if (svg) {
            btn.innerHTML = svg;
          } else {
            btn.textContent = act.label;
            btn.style.width = 'auto';
            btn.style.padding = '0 7px';
            btn.style.fontSize = '11.5px';
          }
          btn.setAttribute('data-tip', act.title || act.label);
          btn.setAttribute('aria-label', act.label || act.title || '');
          btn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            dispatchShortcut(act.shortcut || {});
          });
          bar.appendChild(btn);
        }

        const sep = document.createElement('span');
        sep.className = 'figcn-bar-sep';
        bar.appendChild(sep);

        const dockBtn = document.createElement('button');
        dockBtn.className = 'figcn-bar-ctrl';
        dockBtn.innerHTML = userState.ui3_dock === 'top' ? UI3_ICONS.dockBottom : UI3_ICONS.dockTop;
        dockBtn.setAttribute('data-tip', userState.ui3_dock === 'top' ? '停靠到底部' : '停靠到顶部');
        dockBtn.onclick = () => {
          userState.ui3_dock = userState.ui3_dock === 'top' ? 'bottom' : 'top';
          bar.className = userState.ui3_dock === 'top' ? 'dock-top' : 'dock-bottom';
          dockBtn.innerHTML = userState.ui3_dock === 'top' ? UI3_ICONS.dockBottom : UI3_ICONS.dockTop;
          dockBtn.setAttribute('data-tip', userState.ui3_dock === 'top' ? '停靠到底部' : '停靠到顶部');
          persistState();
        };
        bar.appendChild(dockBtn);

        const hideBtn = document.createElement('button');
        hideBtn.className = 'figcn-bar-ctrl';
        hideBtn.innerHTML = UI3_ICONS.collapse;
        hideBtn.setAttribute('data-tip', '收起快捷栏');
        hideBtn.onclick = () => {
          userState.ui3_collapsed = true;
          persistState();
          rebuildInner();
        };
        bar.appendChild(hideBtn);
      }

      rebuildInner();
      document.body.appendChild(bar);
    }

    renderBar();
    let lastPath = location.pathname;
    setInterval(() => {
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        renderBar();
      }
    }, 1000);
  }


  function bootstrap() {
    if (!flags.font_picker && !flags.ui3_toolbar) return;
    console.log('[FigCN] 增强模块已激活:', flags);
    injectBaseStyles();
    if (flags.font_picker) initFontPickerEnhancer();
    if (flags.ui3_toolbar) initUi3Toolbar();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadConfigAndState, { once: true });
  } else {
    loadConfigAndState();
  }
})();
