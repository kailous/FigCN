(() => {
  if (window.__FIGCN_ENHANCE_LOADED__) return;
  window.__FIGCN_ENHANCE_LOADED__ = true;

  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const CONFIG_URL = '/__figcn__/rules.json';
  const STATE_URL = '/__figcn__/state.json';

  let flags = { plugin_search: false, font_picker: false, ui3_toolbar: false, plugin_sidebar: false };
  let rules = null;
  let userState = {
    favorite_fonts: [],
    ui3_dock: 'bottom',
    ui3_collapsed: false,
    ui3_context_only: true,
    ui3_pinned_actions: [],
    plugin_sidebar_pins: [],
    plugin_sidebar_collapsed: false,
  };

  let acknowledged = {};
  let baseline;
  let startupRetry = 1000;
  const request = (url, options={}) => fetch(url, {cache:'no-store', signal:AbortSignal.timeout(12000), ...options});

  async function loadConfigAndState() {
    try {
      const [cfgResp, stateResp] = await Promise.all([
        request(CONFIG_URL),
        request(STATE_URL).catch(() => null),
      ]);
      if (!cfgResp?.ok) throw Error('Rules unavailable');
      const cfg = await cfgResp.json();
      flags = cfg.flags || flags;
      rules = cfg.rules || null;

      if (stateResp && stateResp.ok) {
        const s = await stateResp.json().catch(() => null);
        if (s && typeof s === 'object') {
          acknowledged = JSON.parse(JSON.stringify(s));
          for (const key of Object.keys(userState)) {
            if (Object.prototype.hasOwnProperty.call(s, key)) {
              userState[key] = s[key];
            }
          }
        }
      }
      baseline = JSON.parse(JSON.stringify(userState));
      bootstrap(cfg.revision);
    } catch {
      // Never register duplicate listeners if bootstrap itself failed halfway.
      if (baseline) return;
      window.__FIGCN_ENHANCE_LOADED__ = false;
      setTimeout(() => {
        if (window.__FIGCN_ENHANCE_LOADED__) return;
        window.__FIGCN_ENHANCE_LOADED__ = true;
        loadConfigAndState();
      }, startupRetry);
      startupRetry = Math.min(30000, startupRetry * 2);
    }
  }

  let saveTimer, saving = false, saveRetry = 1000;
  const clone = value => JSON.parse(JSON.stringify(value));
  function persistState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushState, 250);
  }

  async function flushState() {
    if (saving || !baseline) return;
    const changes = {}, expected = {};
    for (const [key, value] of Object.entries(userState)) {
      if (JSON.stringify(value) === JSON.stringify(baseline[key])) continue;
      changes[key] = clone(value);
      expected[key] = acknowledged[key] ?? null;
    }
    if (!Object.keys(changes).length) return;
    saving = true;
    try {
      const result = await request('/__figcn__/state-patch.json', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes, expected }),
      });
      if (result.status === 409) {
        const res = await request(STATE_URL);
        if (!res.ok) throw Error();
        const latest = await res.json();
        for (const key of Object.keys(changes)) {
          if (JSON.stringify(latest[key] ?? null) === JSON.stringify(expected[key])) continue;
          acknowledged[key] = latest[key];
          if (latest[key] !== undefined) {
            baseline[key] = clone(latest[key]);
            if (JSON.stringify(userState[key]) === JSON.stringify(changes[key])) userState[key] = latest[key];
          }
        }
        console.warn('[FigCN] 其他窗口已修改同一偏好，已保留最新保存值。');
      } else {
        if (!result.ok) throw Error();
        Object.assign(acknowledged, changes);
        Object.assign(baseline, changes);
      }
      saveRetry = 1000;
      persistState();
    } catch {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushState, saveRetry);
      saveRetry = Math.min(30000, saveRetry * 2);
    } finally { saving = false; }
  }

  window.addEventListener('pagehide', flushState);

  function injectBaseStyles() {
    if (document.getElementById('figcn-enhance-style')) return;
    const style = document.createElement('style');
    style.id = 'figcn-enhance-style';
    style.textContent = `
      .figcn-font-star {
        display: inline-grid;
        place-items: center;
        align-self: center;
        vertical-align: middle;
        margin: 0 2px 0 auto;
        width: 24px;
        height: 24px;
        flex: 0 0 24px;
        border-radius: 5px;
        cursor: pointer;
        opacity: 0;
        user-select: none;
        transition: opacity 100ms, background-color 100ms, color 100ms;
      }
      .figcn-font-star svg, .figcn-fav-chip svg {
        display: block;
        flex: none;
        pointer-events: none;
        fill: none;
      }
      [data-figcn-decorated="1"]:hover .figcn-font-star:not(.is-fav):not(:hover) {
        opacity: .7;
      }
      .figcn-font-star:hover, .figcn-font-star.is-fav, .figcn-fav-chip svg {
        opacity: 1;
        color: #ffc557;
      }
      .figma-light :is(.figcn-font-star:hover, .figcn-font-star.is-fav, .figcn-fav-chip svg) {
        color: #ad6800;
      }
      .figcn-font-star.is-fav svg, .figcn-fav-chip svg { fill: currentColor; }
      .figcn-font-star:hover { background: rgba(240, 169, 45, .16); }
      .figcn-font-star:active { background: rgba(240, 169, 45, .26); }
      .figcn-fav-chip span {
        overflow: hidden;
        text-overflow: ellipsis;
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
        padding: 7px 0 0;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        flex-shrink: 0;
      }
      #figcn-fav-bar .figcn-fav-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 0 7px;
        height: 22px;
        box-sizing: border-box;
        border-radius: 5px;
        font-size: 11px;
        line-height: 1.4;
        white-space: nowrap;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        border: 1px solid transparent;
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
        box-shadow: 0 6px 22px rgba(0, 0, 0, 0.34);
        color: #e8e8e8;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        user-select: none;
        opacity: 1;
        transition: opacity 0.16s ease, transform 0.16s ease;
      }
      #figcn-ui3-bar.dock-top { top: 52px; }
      #figcn-ui3-bar.dock-bottom { bottom: 68px; }
      #figcn-ui3-bar.is-hidden {
        opacity: 0;
        pointer-events: none;
      }
      #figcn-ui3-bar.dock-bottom.is-hidden {
        transform: translate(-50%, 8px);
      }
      #figcn-ui3-bar.dock-top.is-hidden {
        transform: translate(-50%, -8px);
      }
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
      #figcn-ui3-bar button:active,
      #figcn-ui3-bar button.is-active {
        background: rgba(13, 153, 255, 0.34);
        color: #ffffff;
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
      #figcn-ui3-bar .figcn-ctx-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 22px;
        padding: 0 7px;
        margin-right: 2px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 11px;
        font-weight: 500;
        color: rgba(255, 255, 255, 0.78);
        letter-spacing: 0.01em;
        white-space: nowrap;
      }
      #figcn-ui3-bar .figcn-ctx-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: var(--figcn-ctx-accent, #9aa0a6);
        flex-shrink: 0;
      }
      #figcn-ui3-bar .figcn-bar-ctrl {
        width: 24px;
        height: 28px;
        opacity: 0.65;
      }
      #figcn-ui3-bar .figcn-bar-ctrl:hover,
      #figcn-ui3-bar .figcn-bar-ctrl.is-active {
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
      #figcn-ui3-more-menu {
        position: fixed;
        z-index: 100002;
        display: none;
        flex-direction: column;
        gap: 2px;
        min-width: 186px;
        padding: 5px;
        border-radius: 10px;
        background: rgba(36, 36, 36, 0.97);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.44);
        color: #ececec;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        user-select: none;
      }
      #figcn-ui3-more-menu.is-open {
        display: flex;
      }
      #figcn-ui3-more-menu .figcn-more-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 5px 4px 8px;
        border-radius: 6px;
        cursor: pointer;
        font-size: 12px;
        line-height: 1.3;
        color: #ececec;
        transition: background 0.1s;
      }
      #figcn-ui3-more-menu .figcn-more-item:hover {
        background: rgba(13, 153, 255, 0.24);
        color: #ffffff;
      }
      #figcn-ui3-more-menu .figcn-more-left {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1;
      }
      #figcn-ui3-more-menu .figcn-more-left svg {
        width: 14px;
        height: 14px;
        opacity: 0.9;
        flex-shrink: 0;
      }
      #figcn-ui3-more-menu .figcn-more-right {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }
      #figcn-ui3-more-menu .figcn-more-kbd {
        font-size: 10.5px;
        opacity: 0.58;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      #figcn-ui3-more-menu .figcn-pin-btn {
        all: unset;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        border-radius: 5px;
        color: rgba(255, 255, 255, 0.42);
        cursor: pointer;
        transition: background 0.12s, color 0.12s, opacity 0.12s;
      }
      #figcn-ui3-more-menu .figcn-pin-btn:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
      }
      #figcn-ui3-more-menu .figcn-pin-btn.is-pinned {
        color: #38bdf8;
        background: rgba(56, 189, 248, 0.16);
      }
      #figcn-ui3-more-menu .figcn-pin-btn svg {
        width: 13px;
        height: 13px;
        display: block;
      }
      #figcn-ui3-more-menu .figcn-more-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-top: 3px;
        padding: 5px 7px 2px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 10.5px;
        color: rgba(255, 255, 255, 0.52);
      }
      #figcn-ui3-more-menu .figcn-more-reset {
        all: unset;
        cursor: pointer;
        color: #38bdf8;
        font-size: 10.5px;
        padding: 1px 4px;
        border-radius: 4px;
      }
      #figcn-ui3-more-menu .figcn-more-reset:hover {
        background: rgba(56, 189, 248, 0.16);
      }

      /* ===== 常用插件侧边栏（右侧贴边浮窗） ===== */
      #figcn-plugin-bar {
        position: fixed;
        top: 64px;
        right: 248px;
        z-index: 99992;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        width: 42px;
        max-height: calc(100vh - 148px);
        padding: 5px 4px;
        box-sizing: border-box;
        border-radius: 11px;
        background: rgba(34, 34, 36, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.11);
        box-shadow: 0 6px 22px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        user-select: none;
        transition: right 0.15s ease, opacity 0.15s ease;
      }
      #figcn-plugin-bar.is-collapsed {
        width: 22px;
        padding: 6px 2px;
        border-radius: 8px;
        gap: 0;
      }
      #figcn-plugin-bar .figcn-pb-list {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        width: 100%;
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: none;
      }
      #figcn-plugin-bar .figcn-pb-list::-webkit-scrollbar {
        display: none;
      }
      #figcn-plugin-bar .figcn-pb-item {
        all: unset;
        position: relative;
        box-sizing: border-box;
        width: 32px;
        height: 32px;
        border-radius: 8px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.12s ease, transform 0.1s ease;
      }
      #figcn-plugin-bar .figcn-pb-item:hover {
        background: rgba(255, 255, 255, 0.12);
      }
      #figcn-plugin-bar .figcn-pb-item:active {
        transform: scale(0.93);
      }
      #figcn-plugin-bar .figcn-pb-item img {
        width: 24px;
        height: 24px;
        border-radius: 6px;
        object-fit: cover;
        display: block;
        pointer-events: none;
      }
      #figcn-plugin-bar .figcn-pb-fallback {
        width: 24px;
        height: 24px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #e2e8f0;
        font-size: 11px;
        font-weight: 600;
        display: flex;
        align-items: center;
        justify-content: center;
        pointer-events: none;
      }
      #figcn-plugin-bar .figcn-pb-fallback.is-local {
        background: rgba(56, 189, 248, 0.14);
        border-color: rgba(56, 189, 248, 0.35);
        color: #38bdf8;
      }
      #figcn-plugin-bar .figcn-pb-subdot {
        position: absolute;
        right: 2px;
        bottom: 2px;
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.72);
        box-shadow: 0 0 0 1.5px rgba(34, 34, 36, 0.95);
        pointer-events: none;
      }
      #figcn-plugin-bar .figcn-pb-status-dot {
        position: absolute;
        right: 2px;
        bottom: 2px;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        box-shadow: 0 0 0 1.5px rgba(34, 34, 36, 0.98);
        pointer-events: none;
        display: none;
      }
      #figcn-plugin-bar .figcn-pb-status-dot.is-connected {
        display: block;
        background: #22c55e;
        box-shadow: 0 0 0 1.5px rgba(34, 34, 36, 0.98), 0 0 6px rgba(34, 197, 94, 0.75);
      }
      #figcn-plugin-bar .figcn-pb-status-dot.is-running {
        display: block;
        background: #f59e0b;
      }
      /* 保留 Figma 的原生图标节点，窗口复用时只需撤掉标记。 */
      button[data-figcn-tuck-patched="1"] > * { display: none !important; }
      button[data-figcn-tuck-patched="1"]::before {
        content: "";
        display: block;
        width: 9px;
        height: 2px;
        border-radius: 1px;
        background: currentColor;
        margin: auto;
      }
      /* 仅隐身收纳 FigCN Bridge 自身浮窗（保持 iframe 与 SSE 连接存活，其他插件完全不受影响） */
      [data-figcn-bridge-tucked="1"] {
        opacity: 0 !important;
        pointer-events: none !important;
        position: fixed !important;
        left: -9999px !important;
        top: -9999px !important;
      }
      /* 展开时将完整的 FigCN Bridge 原生界面紧贴停靠在侧边栏左侧 */
      [data-figcn-bridge-docked="1"] {
        right: var(--figcn-bridge-right) !important;
        top: var(--figcn-bridge-top) !important;
        position: fixed !important;
        left: auto !important;
        transform: none !important;
        z-index: 100002 !important;
      }
      #figcn-plugin-bar .figcn-pb-item.is-active {
        background: rgba(56, 189, 248, 0.22);
      }
      #figcn-plugin-bar .figcn-pb-sep {
        width: 20px;
        height: 1px;
        background: rgba(255, 255, 255, 0.11);
        margin: 2px 0;
        flex-shrink: 0;
      }
      #figcn-plugin-bar .figcn-pb-ctrl {
        all: unset;
        box-sizing: border-box;
        width: 30px;
        height: 26px;
        border-radius: 7px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: rgba(255, 255, 255, 0.62);
        flex-shrink: 0;
        transition: background 0.12s ease, color 0.12s ease;
      }
      #figcn-plugin-bar.is-collapsed .figcn-pb-ctrl {
        width: 18px;
        height: 28px;
      }
      #figcn-plugin-bar .figcn-pb-ctrl:hover {
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
      }
      #figcn-plugin-bar .figcn-pb-ctrl.is-active {
        background: rgba(56, 189, 248, 0.18);
        color: #38bdf8;
      }

      /* 悬浮名称气泡 */
      #figcn-pb-tooltip {
        position: fixed;
        z-index: 100003;
        pointer-events: none;
        display: none;
        padding: 5px 9px;
        border-radius: 7px;
        background: rgba(24, 24, 26, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.13);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.38);
        color: #f5f5f5;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 12px;
        line-height: 1.35;
        white-space: nowrap;
      }
      #figcn-pb-tooltip .figcn-pb-tt-sub {
        font-size: 10.5px;
        color: rgba(255, 255, 255, 0.52);
        margin-top: 1px;
      }

      /* 插件选择/管理浮层 & 子命令菜单 & 右键菜单 */
      #figcn-plugin-picker,
      #figcn-plugin-submenu,
      #figcn-plugin-ctx,
      #figcn-bridge-guide,
      #figcn-bridge-panel {
        position: fixed;
        z-index: 100002;
        display: none;
        flex-direction: column;
        border-radius: 11px;
        background: rgba(30, 30, 33, 0.97);
        border: 1px solid rgba(255, 255, 255, 0.13);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        color: #f3f4f6;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        user-select: none;
      }
      #figcn-plugin-picker.is-open,
      #figcn-plugin-submenu.is-open,
      #figcn-plugin-ctx.is-open,
      #figcn-bridge-guide.is-open,
      #figcn-bridge-panel.is-open {
        display: flex;
      }
      #figcn-bridge-panel {
        width: 248px;
        padding: 12px;
        gap: 9px;
      }
      #figcn-bridge-panel .figcn-bp-status {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        border-radius: 99px;
        font-size: 11px;
        font-weight: 500;
        align-self: flex-start;
      }
      #figcn-bridge-panel .figcn-bp-status.is-connected {
        background: rgba(34, 197, 94, 0.14);
        color: #4ade80;
      }
      #figcn-bridge-panel .figcn-bp-status.is-running {
        background: rgba(245, 158, 11, 0.14);
        color: #fbbf24;
      }
      #figcn-bridge-panel .figcn-bp-info {
        font-size: 11px;
        line-height: 1.5;
        color: rgba(255, 255, 255, 0.65);
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 8px;
        padding: 7px 9px;
      }
      #figcn-bridge-panel .figcn-bp-actions {
        display: flex;
        gap: 6px;
      }
      #figcn-bridge-panel .figcn-bp-btn {
        all: unset;
        box-sizing: border-box;
        flex: 1;
        height: 28px;
        border-radius: 99px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11.5px;
        cursor: pointer;
        background: rgba(255, 255, 255, 0.09);
        color: rgba(255, 255, 255, 0.88);
        transition: background 0.12s ease;
      }
      #figcn-bridge-panel .figcn-bp-btn:hover {
        background: rgba(255, 255, 255, 0.16);
      }
      #figcn-bridge-panel .figcn-bp-btn.is-danger {
        background: rgba(239, 68, 68, 0.16);
        color: #fca5a5;
      }
      #figcn-bridge-panel .figcn-bp-btn.is-danger:hover {
        background: rgba(239, 68, 68, 0.28);
      }
      #figcn-bridge-guide {
        width: 286px;
        padding: 12px;
        gap: 9px;
      }
      #figcn-bridge-guide .figcn-bg-head {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      #figcn-bridge-guide .figcn-bg-title {
        font-size: 13px;
        font-weight: 600;
        color: #ffffff;
      }
      #figcn-bridge-guide .figcn-bg-sub {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.56);
        margin-top: 1px;
      }
      #figcn-bridge-guide .figcn-bg-steps {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 11.5px;
        line-height: 1.5;
        color: rgba(255, 255, 255, 0.82);
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 8px;
        padding: 9px 10px;
      }
      #figcn-bridge-guide .figcn-bg-path {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        color: #38bdf8;
        background: rgba(56, 189, 248, 0.1);
        border: 1px solid rgba(56, 189, 248, 0.24);
        border-radius: 6px;
        padding: 5px 8px;
        word-break: break-all;
        user-select: text;
      }
      #figcn-bridge-guide .figcn-bg-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      #figcn-bridge-guide .figcn-bg-btn {
        all: unset;
        box-sizing: border-box;
        flex: 1;
        height: 28px;
        border-radius: 99px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        background: #0d99ff;
        color: #ffffff;
        transition: opacity 0.12s ease;
      }
      #figcn-bridge-guide .figcn-bg-btn:hover {
        opacity: 0.9;
      }
      #figcn-bridge-guide .figcn-bg-btn.is-ghost {
        flex: 0 0 auto;
        padding: 0 12px;
        background: rgba(255, 255, 255, 0.09);
        color: rgba(255, 255, 255, 0.8);
      }
      #figcn-plugin-picker {
        width: 272px;
        max-height: 420px;
        padding: 8px;
        gap: 6px;
      }
      #figcn-plugin-picker .figcn-pp-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 2px 4px 4px;
        font-size: 12px;
        font-weight: 600;
        color: rgba(255, 255, 255, 0.9);
      }
      #figcn-plugin-picker .figcn-pp-count {
        font-size: 11px;
        font-weight: 400;
        color: rgba(255, 255, 255, 0.48);
      }
      #figcn-plugin-picker .figcn-pp-search {
        width: 100%;
        box-sizing: border-box;
        height: 28px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        color: #f5f5f5;
        font-size: 12px;
        outline: none;
      }
      #figcn-plugin-picker .figcn-pp-search:focus {
        border-color: rgba(56, 189, 248, 0.65);
      }
      #figcn-plugin-picker .figcn-pp-list {
        display: flex;
        flex-direction: column;
        gap: 2px;
        overflow-y: auto;
        overscroll-behavior: contain;
        max-height: 320px;
        padding-right: 4px;
      }
      #figcn-plugin-picker .figcn-pp-list::-webkit-scrollbar {
        width: 5px;
      }
      #figcn-plugin-picker .figcn-pp-list::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.2);
        border-radius: 99px;
      }
      #figcn-plugin-picker .figcn-pp-list::-webkit-scrollbar-track {
        background: transparent;
      }
      #figcn-plugin-picker .figcn-pp-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 5px 6px;
        border-radius: 7px;
        cursor: pointer;
        transition: background 0.1s ease;
      }
      #figcn-plugin-picker .figcn-pp-row:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      #figcn-plugin-picker .figcn-pp-icon {
        width: 22px;
        height: 22px;
        border-radius: 5px;
        object-fit: cover;
        flex-shrink: 0;
      }
      #figcn-plugin-picker .figcn-pp-meta {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      #figcn-plugin-picker .figcn-pp-name {
        font-size: 12px;
        color: #f3f4f6;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #figcn-plugin-picker .figcn-pp-tag {
        font-size: 10px;
        color: rgba(255, 255, 255, 0.45);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #figcn-plugin-picker .figcn-pp-pin {
        all: unset;
        box-sizing: border-box;
        height: 22px;
        padding: 0 8px;
        border-radius: 99px;
        font-size: 11px;
        cursor: pointer;
        flex-shrink: 0;
        background: rgba(255, 255, 255, 0.09);
        color: rgba(255, 255, 255, 0.78);
        transition: background 0.12s, color 0.12s;
      }
      #figcn-plugin-picker .figcn-pp-pin:hover {
        background: rgba(255, 255, 255, 0.18);
        color: #fff;
      }
      #figcn-plugin-picker .figcn-pp-pin.is-pinned {
        background: rgba(56, 189, 248, 0.2);
        color: #38bdf8;
      }
      #figcn-plugin-picker .figcn-pp-empty {
        padding: 20px 10px;
        text-align: center;
        font-size: 11.5px;
        color: rgba(255, 255, 255, 0.48);
        line-height: 1.5;
      }

      #figcn-plugin-submenu,
      #figcn-plugin-ctx {
        min-width: 160px;
        max-width: 240px;
        padding: 5px;
        gap: 2px;
      }
      .figcn-pm-title {
        padding: 4px 8px 5px;
        font-size: 11px;
        font-weight: 600;
        color: rgba(255, 255, 255, 0.52);
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        margin-bottom: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .figcn-pm-item {
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 7px;
        width: 100%;
        padding: 6px 8px;
        border-radius: 6px;
        font-size: 12px;
        color: #f3f4f6;
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .figcn-pm-item:hover {
        background: rgba(56, 189, 248, 0.2);
        color: #ffffff;
      }
      .figcn-pm-item.is-danger:hover {
        background: rgba(239, 68, 68, 0.22);
        color: #fca5a5;
      }

      /* 左侧工具面板行内快捷固定按钮 */
      .figcn-tools-pin-btn {
        all: unset;
        box-sizing: border-box;
        width: 24px;
        height: 24px;
        border-radius: 5px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        color: rgba(255, 255, 255, 0.58);
        margin-right: 2px;
        flex-shrink: 0;
        transition: background 0.12s ease, color 0.12s ease, opacity 0.12s ease;
      }
      .figcn-tools-pin-btn:hover {
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
      }
      .figcn-tools-pin-btn.is-pinned {
        color: #38bdf8;
      }

      /* 左侧工具栏 "..." 弹出菜单内注入项 */
      .figcn-tools-menu-pin {
        box-sizing: border-box;
        width: 100%;
        display: flex;
        align-items: center;
        gap: 7px;
        height: 28px;
        padding: 0 12px;
        font-size: 12px;
        line-height: 16px;
        color: inherit;
        cursor: pointer;
        border-radius: 5px;
        white-space: nowrap;
      }
      .figcn-tools-menu-pin:hover {
        background: var(--color-bg-brand, #0d99ff);
        color: #ffffff;
      }

      /* 轻量操作提示气泡 */
      #figcn-pb-toast {
        position: fixed;
        bottom: 76px;
        left: 50%;
        transform: translateX(-50%) translateY(8px);
        z-index: 100004;
        padding: 7px 14px;
        border-radius: 99px;
        background: rgba(24, 24, 26, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
        color: #f5f5f5;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 12px;
        pointer-events: none;
        opacity: 0;
        transition: opacity 0.18s ease, transform 0.18s ease;
      }
      #figcn-pb-toast.is-show {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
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
    const domCfg = (rules && rules.dom_selectors && rules.dom_selectors.font_picker) || {};
    const dropdownSelectors = domCfg.dropdown_containers || [];
    const optionSelectors = domCfg.option_items || ["[role='option']"];
    const searchInputSelectors = domCfg.search_inputs || ["input[type='search']", "input[type='text']"];

    const lowerAliasMap = new Map();
    const fontSearchIndex = [];
    let signature = '';
    function replaceFonts(fonts) {
      if (!fonts?.aliases || !Object.keys(fonts.aliases).length ||
          Object.values(fonts.aliases).some(v => typeof v !== 'string' || !v.trim())) return false;
      const next = JSON.stringify(fonts);
      if (next === signature) return false;
      signature = next;
      const pinyinMap = fonts.pinyin || {};
      lowerAliasMap.clear();
      fontSearchIndex.length = 0;
      for (const [en, zh] of Object.entries(fonts.aliases)) {
        const enLower = en.toLowerCase();
        const zhLower = zh.toLowerCase();
        const pyLower = String(pinyinMap[en] || '').toLowerCase();
        lowerAliasMap.set(enLower, { en, zh });
        fontSearchIndex.push({ en, zh, enLower, zhLower, pyLower });
      }
      return true;
    }
    replaceFonts(rules?.fonts);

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

    function fontStarIcon(size) {
      return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 2.5 15 8.7 22 9.7 17 14.6 18.2 21.5 12 18.2 5.8 21.5 7 14.6 2 9.7 9 8.7Z"/></svg>`;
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
        chip.innerHTML = fontStarIcon(11);
        const label = document.createElement('span');
        label.textContent = info ? info.zh : fontName;
        chip.appendChild(label);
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

        item.addEventListener('mouseenter', () => {
          const name = (item.getAttribute('data-value') || item.textContent || '').trim();
          const info = lookupChineseAlias(name);
          if (!info || name.includes(info.zh)) return;
          item.removeAttribute('title');
          showFontTooltip(item, popup, info.zh, name);
        });
        item.addEventListener('mouseleave', hideFontTooltip);

        const star = document.createElement('span');
        star.className = 'figcn-font-star';
        star.innerHTML = fontStarIcon(15);
        function updateStar() {
          const favorite = isFavorite(rawText);
          star.classList.toggle('is-fav', favorite);
          star.title = favorite ? '取消收藏字体' : '收藏常用字体';
        }
        updateStar();
        star.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.button !== 0) return;
          toggleFavorite(rawText);
          updateStar();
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
    return async function refreshFonts() {
      const res = await request(CONFIG_URL);
      if (!res.ok) throw Error('Font rules unavailable');
      if (!replaceFonts((await res.json()).rules?.fonts)) return;
      hideFontTooltip();
      scheduleScan();
      const popup = findActiveFontPickerPopup();
      const input = popup && findSearchInput(popup);
      if (input && input === document.activeElement && input.value) {
        renderFontSearchResults(popup, input, input.value);
      }
    };
  }

  // ==================== 2. UI3 选中图层上下文快捷面板（智能浮现 + 官方快捷键派发） ====================
  const UI3_ICONS = {
    // 4-diamond Figma Component icon
    component: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><path d="M8 1.8L10.3 4.1L8 6.4L5.7 4.1L8 1.8Z"/><path d="M8 9.6L10.3 11.9L8 14.2L5.7 11.9L8 9.6Z"/><path d="M4.1 5.7L6.4 8L4.1 10.3L1.8 8L4.1 5.7Z"/><path d="M11.9 5.7L14.2 8L11.9 10.3L9.6 8L11.9 5.7Z"/></svg>',
    // Multiple Components icon
    multiComponent: '<svg viewBox="4 4 16 16" fill="none"><path fill="currentColor" d="M10.225 13.082a.5.5 0 0 1 .629.064l2 2a.5.5 0 0 1 0 .707l-2 2a.5.5 0 0 1-.707 0l-2-2a.5.5 0 0 1 0-.707l2-2zm4.922 2.064a.5.5 0 1 1 .707.707l-2 2a.5.5 0 1 1-.707-.707zm-5.94.354 1.293 1.293 1.293-1.293-1.293-1.293zM6.725 9.582a.5.5 0 0 1 .629.064l2 2a.5.5 0 0 1 0 .707l-2 2a.5.5 0 0 1-.708 0l-2-2a.5.5 0 0 1 0-.707l2-2zm7 0a.5.5 0 0 1 .629.064l2 2a.5.5 0 0 1 0 .707l-2 2a.5.5 0 0 1-.707 0l-2-2a.5.5 0 0 1 0-.707l2-2zm2.922.064a.5.5 0 0 1 .707 0l2 2a.5.5 0 0 1 0 .707l-2 2a.5.5 0 1 1-.707-.707L18.293 12l-1.646-1.646a.5.5 0 0 1 0-.708M5.707 12 7 13.293 8.293 12 7 10.707zm7 0L14 13.293 15.293 12 14 10.707zm-2.482-5.918a.5.5 0 0 1 .629.064l2 2a.5.5 0 0 1 0 .708l-2 2a.5.5 0 0 1-.707 0l-2-2a.5.5 0 0 1 0-.708l2-2zM9.207 8.5 10.5 9.793 11.793 8.5 10.5 7.207zm3.94-2.354a.5.5 0 0 1 .707 0l2 2a.5.5 0 1 1-.707.708l-2-2a.5.5 0 0 1 0-.708"></path></svg>',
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
    // Remove auto layout icon
    removeAutolayout: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2" stroke-dasharray="2.4 2"/><path d="M5.5 8H10.5"/></svg>',
    // Frame selection icon (#)
    frame: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M5.2 2.2V13.8M10.8 2.2V13.8M2.2 5.2H13.8M2.2 10.8H13.8"/></svg>',
    // Text style icons
    bold: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.8 3.2H8.6A2.3 2.3 0 0 1 8.6 7.8H4.8V3.2Z"/><path d="M4.8 7.8H9.2A2.5 2.5 0 0 1 9.2 12.8H4.8V7.8Z"/></svg>',
    italic: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.8 3.2H11.6M4.4 12.8H9.2M9.2 3.2L6.8 12.8"/></svg>',
    underline: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 3V7.6A3.4 3.4 0 0 0 11.4 7.6V3"/><path d="M3.5 13H12.5"/></svg>',
    textLeft: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M2.6 4H13.4M2.6 8H9.8M2.6 12H11.8"/></svg>',
    textCenter: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M2.6 4H13.4M4.4 8H11.6M3.4 12H12.6"/></svg>',
    textRight: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M2.6 4H13.4M6.2 8H13.4M4.2 12H13.4"/></svg>',
    // Alignment icons for multi-selection
    alignLeft: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M2.8 2.4V13.6"/><rect x="5" y="4.2" width="8" height="2.8" rx="0.7" fill="currentColor" stroke="none"/><rect x="5" y="9" width="5.2" height="2.8" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    alignHCenter: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M8 2.2V13.8"/><rect x="3.2" y="4.2" width="9.6" height="2.8" rx="0.7" fill="currentColor" stroke="none"/><rect x="4.8" y="9" width="6.4" height="2.8" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    alignRight: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M13.2 2.4V13.6"/><rect x="3" y="4.2" width="8" height="2.8" rx="0.7" fill="currentColor" stroke="none"/><rect x="5.8" y="9" width="5.2" height="2.8" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    alignTop: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M2.4 2.8H13.6"/><rect x="4.2" y="5" width="2.8" height="8" rx="0.7" fill="currentColor" stroke="none"/><rect x="9" y="5" width="2.8" height="5.2" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    alignVCenter: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M2.2 8H13.8"/><rect x="4.2" y="3.2" width="2.8" height="9.6" rx="0.7" fill="currentColor" stroke="none"/><rect x="9" y="4.8" width="2.8" height="6.4" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    alignBottom: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M2.4 13.2H13.6"/><rect x="4.2" y="3" width="2.8" height="8" rx="0.7" fill="currentColor" stroke="none"/><rect x="9" y="5.8" width="2.8" height="5.2" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    // Outline stroke icon
    outline: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><rect x="5.5" y="5.5" width="5" height="5" rx="0.8"/></svg>',
    // Group selection icon
    group: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2.3" y="2.3" width="11.4" height="11.4" rx="1.8" stroke-dasharray="2.4 2"/><rect x="4.8" y="4.8" width="3.8" height="3.8" rx="0.7"/><rect x="7.4" y="7.4" width="3.8" height="3.8" rx="0.7" fill="currentColor" stroke="none"/></svg>',
    // Ungroup selection icon
    ungroup: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2.4" y="2.4" width="5" height="5" rx="1"/><rect x="8.6" y="8.6" width="5" height="5" rx="1"/><path d="M10.5 3.2L12.8 5.5M12.8 3.2L10.5 5.5"/></svg>',
    // Flip horizontal icon
    flipH: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2V13.8" stroke-dasharray="2 1.8"/><path d="M6.2 4.2L2.4 11.8H6.2V4.2Z" fill="currentColor" stroke="none"/><path d="M9.8 4.2L13.6 11.8H9.8V4.2Z"/></svg>',
    // Flip vertical icon
    flipV: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8H13.8" stroke-dasharray="2 1.8"/><path d="M4.2 6.2L11.8 2.4V6.2H4.2Z" fill="currentColor" stroke="none"/><path d="M4.2 9.8L11.8 13.6V9.8H4.2Z"/></svg>',
    // Copy style properties
    copyProps: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="5.4" y="5.4" width="8" height="8" rx="1.5"/><path d="M10.6 5.4V3.8A1.4 1.4 0 0 0 9.2 2.4H3.8A1.4 1.4 0 0 0 2.4 3.8V9.2A1.4 1.4 0 0 0 3.8 10.6H5.4"/></svg>',
    // Paste style properties
    pasteProps: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="4" width="9.6" height="9.8" rx="1.6"/><path d="M6 2.5H10A1 1 0 0 1 11 3.5V4.8H5V3.5A1 1 0 0 1 6 2.5Z"/><path d="M6.2 9.2L7.6 10.6L10.2 7.8"/></svg>',
    // Toggle visibility
    hide: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8C3.6 5.2 5.6 4 8 4C10.4 4 12.4 5.2 14 8C12.4 10.8 10.4 12 8 12C5.6 12 3.6 10.8 2 8Z"/><circle cx="8" cy="8" r="1.8"/></svg>',
    // Toggle lock
    lock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="7.2" width="9" height="6.4" rx="1.5"/><path d="M5.5 7.2V5.3A2.5 2.5 0 0 1 10.5 5.3V7.2"/></svg>',
    // Bring to front / Send to back
    bringFront: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none"/><path d="M11.5 6.5H12.3A1.2 1.2 0 0 1 13.5 7.7V12.3A1.2 1.2 0 0 1 12.3 13.5H7.7A1.2 1.2 0 0 1 6.5 12.3V11.5"/></svg>',
    sendBack: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="6.5" y="6.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none"/><path d="M4.5 9.5H3.7A1.2 1.2 0 0 1 2.5 8.3V3.7A1.2 1.2 0 0 1 3.7 2.5H8.3A1.2 1.2 0 0 1 9.5 3.7V4.5"/></svg>',
    more: '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>',
    pin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M9.6 2.4L13.6 6.4L11.2 8.2L10.6 10.6L5.4 5.4L7.8 4.8L9.6 2.4Z"/><path d="M7.6 8.4L3 13"/></svg>',
    pinFilled: '<svg viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.6 2.4L13.6 6.4L11.2 8.2L10.6 10.6L5.4 5.4L7.8 4.8L9.6 2.4Z"/><path d="M7.6 8.4L3 13" fill="none"/></svg>',
    contextMode: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.5V3H5.5M10.5 3H13V5.5M13 10.5V13H10.5M5.5 13H3V10.5"/><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/></svg>',
    dockTop: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3.5H13"/><path d="M8 12.5V6"/><path d="M5.2 8.6L8 5.8L10.8 8.6"/></svg>',
    dockBottom: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12.5H13"/><path d="M8 3.5V10"/><path d="M5.2 7.4L8 10.2L10.8 7.4"/></svg>',
    collapse: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M4 8H12"/></svg>',
    bolt: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M9.2 1.8L3.8 8.8H7.8L6.8 14.2L12.2 7.2H8.2L9.2 1.8Z"/></svg>',
  };

  function initUi3Toolbar() {
    const cfg = (rules && rules.dom_selectors && rules.dom_selectors.ui3_toolbar) || {};
    const prefixes = cfg.editor_path_prefixes || ['/design/', '/file/', '/board/', '/slides/'];
    const fallbackActions = cfg.actions || [];
    const contextsMap = cfg.contexts || {};
    const contextDetectors = cfg.context_detectors || {};
    const moreActions = cfg.more_actions || [];
    const selectionSelectors = cfg.selection_indicators || [
      "input[aria-label='X']",
      "input[aria-label='Y']",
      "input[aria-label='W']",
      "input[aria-label='H']",
      "input[aria-label='宽度']",
      "input[aria-label='高度']",
      "input[aria-label='旋转']",
      "input[aria-label='Rotation']",
      "[data-testid*='alignment']",
      "[class*='transform_panel']",
      "[class*='position_panel']",
    ];
    if (!fallbackActions.length && !Object.keys(contextsMap).length) return;

    function isEditorPage() {
      const p = location.pathname || '';
      return prefixes.some((pre) => p.startsWith(pre));
    }

    function formatShortcutLabel(sc) {
      if (!sc || !sc.key) return '';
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
      const keyLabel = sc.key.length === 1 ? sc.key.toUpperCase() : sc.key;
      if (isMac) {
        return `${ctrlKey ? '⌃' : ''}${altKey ? '⌥' : ''}${shiftKey ? '⇧' : ''}${metaKey ? '⌘' : ''}${keyLabel}`;
      }
      const parts = [];
      if (ctrlKey) parts.push('Ctrl');
      if (altKey) parts.push('Alt');
      if (shiftKey) parts.push('Shift');
      parts.push(keyLabel);
      return parts.join('+');
    }

    function resolveKeyCode(sc) {
      if (!sc) return 0;
      if (typeof sc.keyCode === 'number') return sc.keyCode;
      if (sc.code === 'BracketLeft' || sc.key === '[') return 219;
      if (sc.code === 'BracketRight' || sc.key === ']') return 221;
      if (sc.key && sc.key.length === 1) {
        const ch = sc.key.toUpperCase().charCodeAt(0);
        if ((ch >= 65 && ch <= 90) || (ch >= 48 && ch <= 57)) return ch;
      }
      return 0;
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
      const keyCode = resolveKeyCode(sc);

      const evInit = {
        key: sc.key,
        code: sc.code,
        keyCode,
        which: keyCode,
        metaKey,
        ctrlKey,
        altKey,
        shiftKey,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      target.dispatchEvent(new KeyboardEvent('keydown', evInit));
      target.dispatchEvent(new KeyboardEvent('keyup', evInit));
    }

    // 触发无原生快捷键的内置动作（如「创建多个组件」）：通过右侧属性栏原生「更多操作」菜单精准点击
    function dispatchFigmaAction(fa) {
      if (!fa) return false;

      const menuLabels = Array.isArray(fa.menuLabels) ? fa.menuLabels : [];
      if (!menuLabels.length) return false;

      const names = Array.isArray(fa.names) ? fa.names : [];
      const available = el => el.offsetWidth > 0 && el.offsetHeight > 0 &&
        !el.closest('#figcn-ui3-bar, #figcn-ui3-more-menu, [aria-disabled="true"], :disabled') &&
        getComputedStyle(el).visibility === 'visible';

      function triggerNativeClick(el) {
        const rect = el.getBoundingClientRect();
        const opts = {
          bubbles: true, cancelable: true, view: window, pointerType: 'mouse',
          isPrimary: true, pointerId: 1, clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2, buttons: 1,
        };
        el.dispatchEvent(new PointerEvent('pointerdown', opts));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        opts.buttons = 0;
        el.dispatchEvent(new PointerEvent('pointerup', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.dispatchEvent(new MouseEvent('click', opts));
      }

      function clickMatchingMenuItem() {
        const selectors = [
          '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="option"]',
          '[role="menu"] button', '[data-testid*="dropdown"] button',
          '[class*="dropdown"] [role="button"]', '[class*="menu"] button',
          '[class*="menu_item--menuItem"]', '[class*="dropdown--option"]',
          ...names.flatMap(name => ['data-action', 'data-testid', 'data-action-id']
            .map(attr => `[${attr}="${CSS.escape(name)}"]`)),
        ];
        for (const el of document.querySelectorAll(selectors.join(','))) {
          const txt = (el.textContent || '').trim().replace(/\s+/g, ' ').toLowerCase();
          const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
          const byName = [el.dataset.action, el.dataset.testid, el.dataset.actionId]
            .some(name => names.includes(name));
          if (!byName && !menuLabels.some(label =>
            txt.startsWith(label.toLowerCase()) || aria === label.toLowerCase())) continue;
          if (!available(el)) continue;
          triggerNativeClick(el);
          return true;
        }
        return false;
      }

      if (clickMatchingMenuItem()) return true;

      // 组件下拉按钮和选区更多操作可能同时存在。
      const triggers = [
        '[data-testid*="component-actions"], [data-testid*="component-dropdown"], [aria-label*="Component actions" i], [aria-label*="组件操作"]',
        '[data-testid="selection-actions-overflow-menu-button"]',
        '[aria-label="更多操作"], [aria-label="More actions" i]',
      ];
      const tried = new Set();
      function openNext() {
        while (triggers.length) {
          const selector = triggers.shift();
          if (!triggers.length && tried.size) break;
          for (const el of document.querySelectorAll(selector)) {
            const button = el.closest('button, [role="button"]') || el.querySelector('button, [role="button"]') || el;
            if (tried.has(button) || !available(button) || !isVisibleInInspector(button)) continue;
            tried.add(button);
            triggerNativeClick(button);
            let attempts = 0;
            function pollMenu() {
              if (clickMatchingMenuItem()) return;
              if (++attempts < 14) return setTimeout(pollMenu, 50);
              if (button.getAttribute('aria-expanded') === 'true') triggerNativeClick(button);
              openNext();
            }
            setTimeout(pollMenu, 40);
            return true;
          }
        }
        return false;
      }
      return openNext();
    }

    // 等鼠标释放后再打开原生菜单，避免同一次 mouseup 将其关闭。
    function bindAction(el, act, handler) {
      if (act.figmaAction) {
        el.addEventListener('mousedown', e => {
          if (e.target.closest('.figcn-pin-btn')) return;
          e.preventDefault();
          e.stopPropagation();
        });
        el.addEventListener('click', handler);
      } else {
        el.addEventListener('mousedown', handler);
      }
    }

    function executeAction(act) {
      if (!act) return;
      if (act.figmaAction) {
        dispatchFigmaAction(act.figmaAction);
        return;
      }
      if (act.shortcut) {
        dispatchShortcut(act.shortcut);
      }
    }

    function isVisibleInInspector(el) {
      if (!el || el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.left > window.innerWidth * 0.55;
    }

    function matchInspectorSelectors(selectors) {
      if (!Array.isArray(selectors) || !selectors.length) return false;
      for (const sel of selectors) {
        try {
          const nodes = document.querySelectorAll(sel);
          for (const el of nodes) {
            if (isVisibleInInspector(el)) return true;
          }
        } catch {}
      }
      return false;
    }

    // 深度上下文感知：识别未选中 / 多选 / 文本 / 组件实例 / 自动布局 / 普通图层
    function detectSelectionContext() {
      let hasSelection = false;
      let hasMixedInput = false;
      for (const sel of selectionSelectors) {
        try {
          const nodes = document.querySelectorAll(sel);
          for (const el of nodes) {
            if (isVisibleInInspector(el)) {
              hasSelection = true;
              if (el.tagName === 'INPUT') {
                const v = (el.value || '').trim().toLowerCase();
                if (v === 'mixed' || v === '混合') {
                  hasMixedInput = true;
                }
              }
            }
          }
        } catch {}
      }
      if (!hasSelection) return 'none';
      if (hasMixedInput || matchInspectorSelectors(contextDetectors.multi)) return 'multi';
      if (matchInspectorSelectors(contextDetectors.text)) return 'text';
      if (matchInspectorSelectors(contextDetectors.instance)) return 'instance';
      if (matchInspectorSelectors(contextDetectors.autolayout)) return 'autolayout';
      return 'default';
    }

    function getContextSpec(ctxKey) {
      const effectiveKey = ctxKey === 'none' ? 'default' : ctxKey;
      const spec = contextsMap[effectiveKey] || contextsMap.default;
      if (spec && Array.isArray(spec.actions) && spec.actions.length) {
        return spec;
      }
      return { badge: '图层', accent: '#9aa0a6', actions: fallbackActions };
    }

    function getPinnedIds() {
      return Array.isArray(userState.ui3_pinned_actions) ? userState.ui3_pinned_actions : [];
    }

    function isActionPinned(id) {
      return getPinnedIds().includes(id);
    }

    function togglePinAction(id) {
      const list = [...getPinnedIds()];
      const idx = list.indexOf(id);
      if (idx >= 0) {
        list.splice(idx, 1);
      } else {
        list.push(id);
      }
      userState.ui3_pinned_actions = list;
      persistState();
    }

    let moreMenu = null;
    let moreBtnRef = null;
    let renderedContext = null;
    let rebuildBarInner = null;

    function closeMoreMenu() {
      if (moreMenu) moreMenu.classList.remove('is-open');
      if (moreBtnRef) moreBtnRef.classList.remove('is-active');
    }

    function positionMoreMenu(anchorBtn, bar) {
      if (!moreMenu || !anchorBtn || !bar) return;
      const rect = anchorBtn.getBoundingClientRect();
      const menuRect = moreMenu.getBoundingClientRect();
      const left = Math.max(12, Math.min(window.innerWidth - menuRect.width - 12, rect.left + rect.width / 2 - menuRect.width / 2));
      moreMenu.style.left = `${left}px`;
      if (bar.classList.contains('dock-top')) {
        moreMenu.style.top = `${rect.bottom + 8}px`;
        moreMenu.style.bottom = 'auto';
      } else {
        moreMenu.style.bottom = `${window.innerHeight - rect.top + 8}px`;
        moreMenu.style.top = 'auto';
      }
    }

    function renderMoreMenuContent(bar) {
      if (!moreMenu) return;
      moreMenu.innerHTML = '';
      for (const act of moreActions) {
        const item = document.createElement('div');
        item.className = 'figcn-more-item';
        const svg = (act.svg && act.svg.startsWith('<svg'))
          ? act.svg
          : (UI3_ICONS[act.icon] || UI3_ICONS[act.id] || '');
        const kbd = formatShortcutLabel(act.shortcut);
        const pinned = isActionPinned(act.id);

        const left = document.createElement('span');
        left.className = 'figcn-more-left';
        left.innerHTML = `${svg}<span>${act.label}</span>`;
        item.appendChild(left);

        const right = document.createElement('span');
        right.className = 'figcn-more-right';
        if (kbd) {
          const kbdEl = document.createElement('span');
          kbdEl.className = 'figcn-more-kbd';
          kbdEl.textContent = kbd;
          right.appendChild(kbdEl);
        }

        const pinBtn = document.createElement('button');
        pinBtn.className = 'figcn-pin-btn' + (pinned ? ' is-pinned' : '');
        pinBtn.innerHTML = pinned ? UI3_ICONS.pinFilled : UI3_ICONS.pin;
        pinBtn.title = pinned ? '从上下文菜单取消固定' : '固定到上下文菜单';
        pinBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          togglePinAction(act.id);
          if (typeof rebuildBarInner === 'function') {
            rebuildBarInner(renderedContext || 'default', true);
          }
          renderMoreMenuContent(bar);
          if (moreBtnRef) {
            moreBtnRef.classList.add('is-active');
            positionMoreMenu(moreBtnRef, bar);
          }
        });
        right.appendChild(pinBtn);
        item.appendChild(right);

        bindAction(item, act, (e) => {
          if (e.target.closest('.figcn-pin-btn')) return;
          e.preventDefault();
          e.stopPropagation();
          closeMoreMenu();
          executeAction(act);
          scheduleVisibilityCheck();
        });
        moreMenu.appendChild(item);
      }

      const pinnedCount = getPinnedIds().length;
      const footer = document.createElement('div');
      footer.className = 'figcn-more-footer';
      const tip = document.createElement('span');
      tip.textContent = pinnedCount > 0 ? `已固定 ${pinnedCount} 个到主栏` : '点右侧图钉可放到外面';
      footer.appendChild(tip);

      if (pinnedCount > 0) {
        const resetBtn = document.createElement('button');
        resetBtn.className = 'figcn-more-reset';
        resetBtn.textContent = '恢复默认';
        resetBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          userState.ui3_pinned_actions = [];
          persistState();
          if (typeof rebuildBarInner === 'function') {
            rebuildBarInner(renderedContext || 'default', true);
          }
          renderMoreMenuContent(bar);
          if (moreBtnRef) {
            moreBtnRef.classList.add('is-active');
            positionMoreMenu(moreBtnRef, bar);
          }
        });
        footer.appendChild(resetBtn);
      }
      moreMenu.appendChild(footer);
    }

    function ensureMoreMenu(bar) {
      if (!moreMenu || !document.body.contains(moreMenu)) {
        moreMenu = document.createElement('div');
        moreMenu.id = 'figcn-ui3-more-menu';
        document.body.appendChild(moreMenu);
      }
      renderMoreMenuContent(bar);
      return moreMenu;
    }

    function toggleMoreMenu(anchorBtn, bar) {
      if (!moreActions.length) return;
      const wasOpen = !!(moreMenu && moreMenu.classList.contains('is-open'));
      if (wasOpen) {
        closeMoreMenu();
        return;
      }
      const menu = ensureMoreMenu(bar);
      menu.classList.add('is-open');
      anchorBtn.classList.add('is-active');
      positionMoreMenu(anchorBtn, bar);
    }

    function updateVisibilityAndContext() {
      const bar = document.getElementById('figcn-ui3-bar');
      if (!bar) return;
      const ctx = detectSelectionContext();
      const effectiveCtx = ctx === 'none' ? 'default' : ctx;

      if (!userState.ui3_collapsed && effectiveCtx !== renderedContext && typeof rebuildBarInner === 'function') {
        rebuildBarInner(effectiveCtx);
      }

      if (userState.ui3_collapsed || !userState.ui3_context_only) {
        bar.classList.remove('is-hidden');
        return;
      }
      if (ctx !== 'none') {
        bar.classList.remove('is-hidden');
      } else {
        bar.classList.add('is-hidden');
        closeMoreMenu();
      }
    }

    let visTimer = null;
    function scheduleVisibilityCheck() {
      if (visTimer) return;
      visTimer = setTimeout(() => {
        visTimer = null;
        updateVisibilityAndContext();
      }, 110);
    }

    function renderBar() {
      const existing = document.getElementById('figcn-ui3-bar');
      if (!isEditorPage()) {
        if (existing) existing.remove();
        closeMoreMenu();
        renderedContext = null;
        rebuildBarInner = null;
        return;
      }
      if (existing) {
        updateVisibilityAndContext();
        return;
      }

      const bar = document.createElement('div');
      bar.id = 'figcn-ui3-bar';
      bar.className = userState.ui3_dock === 'top' ? 'dock-top' : 'dock-bottom';

      function rebuildInner(ctxKey, keepMenuOpen) {
        if (!keepMenuOpen) closeMoreMenu();
        moreBtnRef = null;
        bar.innerHTML = '';
        if (userState.ui3_collapsed) {
          renderedContext = null;
          const expandBtn = document.createElement('button');
          expandBtn.className = 'figcn-bar-expand';
          expandBtn.innerHTML = `${UI3_ICONS.bolt}<span>FigCN</span>`;
          expandBtn.setAttribute('data-tip', '展开上下文菜单');
          expandBtn.onclick = () => {
            userState.ui3_collapsed = false;
            persistState();
            const detected = detectSelectionContext();
            rebuildInner(detected === 'none' ? 'default' : detected);
            updateVisibilityAndContext();
          };
          bar.appendChild(expandBtn);
          return;
        }

        const effectiveKey = ctxKey || 'default';
        renderedContext = effectiveKey;
        const spec = getContextSpec(effectiveKey);
        const actions = spec.actions || fallbackActions;
        const shownIds = new Set(actions.map((a) => a.id));
        const pinnedExtras = getPinnedIds()
          .map((id) => moreActions.find((a) => a.id === id))
          .filter((a) => a && !shownIds.has(a.id));

        if (spec.badge) {
          const badge = document.createElement('span');
          badge.className = 'figcn-ctx-badge';
          if (spec.accent) badge.style.setProperty('--figcn-ctx-accent', spec.accent);
          badge.innerHTML = `<span class="figcn-ctx-dot"></span><span>${spec.badge}</span>`;
          bar.appendChild(badge);
        }

        const appendActionBtn = (act) => {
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
          const kbd = formatShortcutLabel(act.shortcut);
          const baseTitle = act.title || act.label || '';
          const tip = kbd && !baseTitle.includes('(') ? `${baseTitle} (${kbd})` : baseTitle;
          btn.setAttribute('data-tip', tip);
          btn.setAttribute('aria-label', act.label || baseTitle);
          bindAction(btn, act, (e) => {
            e.preventDefault();
            closeMoreMenu();
            executeAction(act);
            scheduleVisibilityCheck();
          });
          bar.appendChild(btn);
        };

        let prevGroup = null;
        for (const act of actions) {
          if (prevGroup && act.group && act.group !== prevGroup) {
            const groupSep = document.createElement('span');
            groupSep.className = 'figcn-bar-sep';
            bar.appendChild(groupSep);
          }
          prevGroup = act.group || prevGroup;
          appendActionBtn(act);
        }

        if (pinnedExtras.length) {
          const pinSep = document.createElement('span');
          pinSep.className = 'figcn-bar-sep';
          bar.appendChild(pinSep);
          for (const act of pinnedExtras) {
            appendActionBtn(act);
          }
        }

        if (moreActions.length) {
          const moreBtn = document.createElement('button');
          moreBtn.innerHTML = UI3_ICONS.more;
          moreBtn.setAttribute('data-tip', '更多图层操作');
          moreBtn.setAttribute('aria-label', '更多图层操作');
          moreBtn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleMoreMenu(moreBtn, bar);
          });
          moreBtnRef = moreBtn;
          bar.appendChild(moreBtn);
        }

        const sep = document.createElement('span');
        sep.className = 'figcn-bar-sep';
        bar.appendChild(sep);

        const ctxBtn = document.createElement('button');
        ctxBtn.className = 'figcn-bar-ctrl' + (userState.ui3_context_only ? ' is-active' : '');
        ctxBtn.innerHTML = UI3_ICONS.contextMode;
        ctxBtn.setAttribute(
          'data-tip',
          userState.ui3_context_only ? '上下文模式：选中图层时浮现（点击切换常驻）' : '常驻模式（点击切换仅选中时浮现）'
        );
        ctxBtn.onclick = () => {
          userState.ui3_context_only = !userState.ui3_context_only;
          ctxBtn.className = 'figcn-bar-ctrl' + (userState.ui3_context_only ? ' is-active' : '');
          ctxBtn.setAttribute(
            'data-tip',
            userState.ui3_context_only ? '上下文模式：选中图层时浮现（点击切换常驻）' : '常驻模式（点击切换仅选中时浮现）'
          );
          persistState();
          updateVisibilityAndContext();
        };
        bar.appendChild(ctxBtn);

        const dockBtn = document.createElement('button');
        dockBtn.className = 'figcn-bar-ctrl';
        dockBtn.innerHTML = userState.ui3_dock === 'top' ? UI3_ICONS.dockBottom : UI3_ICONS.dockTop;
        dockBtn.setAttribute('data-tip', userState.ui3_dock === 'top' ? '停靠到底部' : '停靠到顶部');
        dockBtn.onclick = () => {
          closeMoreMenu();
          userState.ui3_dock = userState.ui3_dock === 'top' ? 'bottom' : 'top';
          bar.classList.toggle('dock-top', userState.ui3_dock === 'top');
          bar.classList.toggle('dock-bottom', userState.ui3_dock !== 'top');
          dockBtn.innerHTML = userState.ui3_dock === 'top' ? UI3_ICONS.dockBottom : UI3_ICONS.dockTop;
          dockBtn.setAttribute('data-tip', userState.ui3_dock === 'top' ? '停靠到底部' : '停靠到顶部');
          persistState();
        };
        bar.appendChild(dockBtn);

        const hideBtn = document.createElement('button');
        hideBtn.className = 'figcn-bar-ctrl';
        hideBtn.innerHTML = UI3_ICONS.collapse;
        hideBtn.setAttribute('data-tip', '收起上下文菜单');
        hideBtn.onclick = () => {
          userState.ui3_collapsed = true;
          persistState();
          rebuildInner('default');
          updateVisibilityAndContext();
        };
        bar.appendChild(hideBtn);
      }

      rebuildBarInner = rebuildInner;
      const initialCtx = detectSelectionContext();
      rebuildInner(initialCtx === 'none' ? 'default' : initialCtx);
      document.body.appendChild(bar);
      updateVisibilityAndContext();
    }

    document.addEventListener('mousedown', (e) => {
      if (moreMenu && moreMenu.classList.contains('is-open')) {
        if (!e.target.closest('#figcn-ui3-more-menu') && !e.target.closest('#figcn-ui3-bar')) {
          closeMoreMenu();
        }
      }
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMoreMenu();
    }, true);
    document.addEventListener('pointerup', scheduleVisibilityCheck, true);
    document.addEventListener('keyup', scheduleVisibilityCheck, true);

    const selObserver = new MutationObserver(scheduleVisibilityCheck);
    selObserver.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    });

    renderBar();
    let lastPath = location.pathname;
    setInterval(() => {
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        renderBar();
      } else if (isEditorPage()) {
        updateVisibilityAndContext();
      }
    }, 1000);
  }


  // Only the editor's resource rows and cards. Plugin frames and commands stay untouched.
  let pluginCatalog = new Map();
  let refreshOpenPicker = null;

  function catalogEntry(plugin) {
    return plugin.isLocal ? null : pluginCatalog.get(String(plugin.id));
  }

  function pluginLabel(plugin) {
    const entry = catalogEntry(plugin);
    return entry ? entry.zh + ' · ' + plugin.name : plugin.name;
  }

  function initPluginCatalog() {
    if (window !== window.top) return;
    const ignored = 'input,textarea,script,style,iframe,[contenteditable]:not([contenteditable=false]),[role=textbox],#figcn-plugin-bar,#figcn-plugin-picker,#figcn-plugin-submenu,#figcn-plugin-ctx';
    const byName = new Map(), candidates = new Set(), changes = new Map();
    const normalize = s => s.trim().replace(/\s+/g, ' ');
    const inEditor = () => /^\/(design|file|board|slides|proto)\//.test(location.pathname);
    let version = '', timer, active = false;

    function original(node) {
      const patch = changes.get(node);
      return normalize(patch?.after === node.data ? patch.before : node.data);
    }

    function titleMatches(title) {
      const exact = byName.get(title);
      if (exact) return exact;
      if (!/(?:…|\.\.\.)$/.test(title)) return;
      const prefix = title.replace(/(?:…|\.\.\.)$/, '').trim();
      if (prefix.length < 8) return;
      const matches = [];
      for (const [name, entries] of byName) {
        if (name.startsWith(prefix)) matches.push(...entries);
      }
      return matches.length ? matches : undefined;
    }

    // Only join consecutive pieces of the approved text, never arbitrary card content.
    function matchDescription(nodes, tagline) {
      const plain = tagline.replace(/^\*\*(.+)\*\*$/, '$1');
      const found = [];
      for (let i = 0; i < nodes.length; i++) {
        let combined = '';
        for (let j = i; j < Math.min(i + 12, nodes.length); j++) {
          const part = original(nodes[j]);
          combined += (combined ? ' ' : '') + part;
          if (combined === tagline || combined === plain) {
            found.push(nodes.slice(i,j+1));
            break;
          }
          if (!tagline.startsWith(combined) && !plain.startsWith(combined)) break;
        }
      }
      return found.length === 1 ? found[0] : null;
    }

    function collect(root) {
      function add(node) {
        if (titleMatches(original(node))) candidates.add(node);
      }
      if (root.nodeType === Node.TEXT_NODE) return add(root);
      if (root.nodeType !== Node.ELEMENT_NODE) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) add(n);
    }

    function identify(node, matches, next) {
      const title = original(node);
      let root = node.parentElement;
      if (!root || root.closest(ignored + ',a[href*="/@"]')) return;
      for (let depth = 0; root && root !== document.body && depth < 9; depth++, root = root.parentElement) {
        if (root.childElementCount > 35 || root.textContent.length > 4500) break;
        const ids = new Set();
        for (const el of root.querySelectorAll('img[src],a[href*="/community/plugin/"]')) {
          try {
            const url = new URL(el.src || el.href, location.href);
            if (url.protocol !== 'https:' || !/(^|\.)figma\.com$/.test(url.hostname)) continue;
            const id = url.pathname.match(/^\/(?:plugins|community\/plugin)\/(\d+)(?:\/|$)/)?.[1];
            if (id) ids.add(id);
          } catch {}
        }
        if (ids.size > 1) break;
        const id = ids.values().next().value;
        const entry = id ? pluginCatalog.get(id) : matches.length === 1 ? matches[0] : null;
        if (!entry) { if (id) break; continue; }
        if (!matches.includes(entry)) break;
        const truncated = normalize(entry.name) !== title;
        const more = root.querySelectorAll('[aria-label^="More actions for "],[aria-label$="的更多操作"]');
        if (more.length > 1 || root.querySelectorAll('h1,h2,h3,[role=heading]').length > 1) break;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const texts = [];
        for (let n; (n = walker.nextNode());) {
          if (original(n) && !n.parentElement.closest(ignored)) texts.push(n);
        }
        const titles = texts.filter(n => original(n) === title && !n.parentElement.closest('a[href*="/@"]'));
        const heading = titles.find(n => n.parentElement.closest('h1,h2,h3,[role=heading]'));
        if ((heading || titles[0]) !== node) break;
        const others = texts.filter(n => n !== node);
        const tagline = normalize(entry.tagline);
        const plain = tagline.replace(/^\*\*(.+)\*\*$/, '$1');
        const notes = matchDescription(others, tagline);
        const author = others.some(n => {
          const value = original(n), creator = normalize(entry.creator);
          const credit = value.replace(/^(?:由\s*|by\s+)/i, '');
          return credit === creator || (credit.startsWith(creator) &&
            /^(?:\s|、|,|，|和|发布)/.test(credit.slice(creator.length)));
        });
        const thumbnail = [...root.querySelectorAll('img[alt]')].some(img =>
          img.alt === 'Thumbnail for ' + title);
        // Hover cards sometimes omit both the publisher and the Community link.
        // Require both exact texts in one card and a unique name for this fallback.
        const scoped = !truncated && matches.length === 1 && title !== plain && plain.length >= 16 &&
          root.matches('[role="tooltip"],[role="dialog"],[data-testid*="plugin-card"]');
        const card = notes && (id || author || thumbnail || scoped);
        const action = more[0]?.getAttribute('aria-label');
        const matchingAction = ['More actions for ' + title, title + ' 的更多操作', title + '的更多操作'].includes(action);
        const count = others.some(n => /^(?:插件\s*)?\d[\d.,]*[km万]?(?:\s*(?:位用户|users))?$/i.test(original(n)));
        const icon = [...root.querySelectorAll('img[alt]')].some(img =>
          [title, title + ' icon', 'Thumbnail for ' + title].includes(img.alt));
        const row = id ? count || matchingAction : (matchingAction && (icon || count)) || (icon && count);
        if (card || (!truncated && row && titles.length === 1)) {
          next.set(node, entry.zh + ' · ' + entry.name);
          // An inner row can match before its parent exposes the description.
          if (card) {
            notes.forEach((part, i) => next.set(part, i === 0 ? entry.shortZh : ''));
            return;
          }
        }
      }
    }

    function scan() {
      timer = null;
      const next = new Map();
      for (const node of candidates) {
        const matches = titleMatches(original(node));
        if (!node.isConnected || !matches || !active) candidates.delete(node);
        else identify(node, matches, next);
      }
      for (const [node, patch] of changes) {
        if (node.data === patch.after && next.get(node) === patch.value) continue;
        if (node.data === patch.after) node.data = patch.before;
        changes.delete(node);
      }
      for (const [node, value] of next) {
        if (changes.has(node)) continue;
        const before = node.data, after = before.replace(before.trim(), () => value);
        changes.set(node, {before, after, value});
        node.data = after;
      }
    }

    const observer = new MutationObserver(records => {
      let dirty = false;
      for (const r of records) {
        if (r.type === 'characterData' && changes.get(r.target)?.after === r.target.data) continue;
        dirty = true;
        if (r.type === 'characterData') collect(r.target);
        for (const n of r.addedNodes) collect(n);
      }
      if (dirty && !timer && (candidates.size || changes.size)) timer = setTimeout(scan, 100);
    });

    function reset() {
      observer.disconnect();
      clearTimeout(timer);
      candidates.clear();
      scan();
      active = inEditor() && byName.size > 0;
      if (!active) return;
      collect(document.body);
      scan();
      observer.observe(document.body, {subtree:true, childList:true, characterData:true, attributes:true,
        attributeFilter:['src','href','alt','aria-label','contenteditable']});
    }

    setInterval(() => { if (active !== (inEditor() && byName.size > 0)) reset(); }, 1500);
    return async function refreshPlugins() {
      const res = await request('/__figcn__/plugins.json?v=' + version);
      if (res.status === 204) return;
      if (!res.ok) throw Error('Plugin catalog unavailable');
      const file = await res.json();
      if (file.schema !== 1 || !file.plugins) throw Error('Invalid plugin catalog');
      pluginCatalog = new Map(Object.entries(file.plugins));
      byName.clear();
      for (const entry of pluginCatalog.values()) {
        const key = normalize(entry.name);
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(entry);
      }
      version = res.headers.get('X-FigCN-Version') || '';
      reset();
      refreshOpenPicker?.();
    };
  }

  // ==================== 3. 常用插件侧边栏（右侧贴边浮窗 + 0ms 秒开 + 工具栏一键固定） ====================
  function initPluginSidebar() {
    const PB_ICONS = {
      plus: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
      collapse: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M6.2 4l4 4-4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      expand: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M9.8 4l-4 4 4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      pin: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M9.7 2.6l3.7 3.7-.9.9-1.1-.4-2.1 2.1.4 2.2-.9.9-2.2-2.2-3.1 3.1-.7-.7 3.1-3.1-2.2-2.2.9-.9 2.2.4 2.1-2.1-.4-1.1.9-.9z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>',
      pinFilled: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M9.7 2.6l3.7 3.7-.9.9-1.1-.4-2.1 2.1.4 2.2-.9.9-2.2-2.2-3.1 3.1-.7-.7 3.1-3.1-2.2-2.2.9-.9 2.2.4 2.1-2.1-.4-1.1.9-.9z" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>',
      code: '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M5.5 4.5L2.5 8l3 3.5M10.5 4.5L13.5 8l-3 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      figcnLogo: '<svg width="24" height="24" viewBox="0 0 128 128" fill="none" style="border-radius:6px;display:block;pointer-events:none"><rect width="128" height="128" rx="26" fill="#181818"/><path d="M33 34C33 25.7157 39.7157 19 48 19H63V49H48C39.7157 49 33 42.2843 33 34Z" stroke="#F94A3A" stroke-width="9"/><path d="M33 64C33 55.7157 39.7157 49 48 49H63V64C63 72.2843 56.2843 79 48 79C39.7157 79 33 72.2843 33 64Z" stroke="#8935FE" stroke-width="9"/><path d="M63 19H78C86.2843 19 93 25.7157 93 34C93 42.2843 86.2843 49 78 49H63V19Z" stroke="#FF8A7A" stroke-width="9"/><path d="M63 64C63 55.7157 69.7157 49 78 49C86.2843 49 93 55.7157 93 64C93 72.2843 86.2843 79 78 79C69.7157 79 63 72.2843 63 64Z" stroke="#39C3FF" stroke-width="9"/><path d="M56 91H42C37.0294 91 33 95.0294 33 100C33 104.971 37.0294 109 42 109H56" stroke="#08D060" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><path d="M70 109V91L93 109V91" stroke="#08D060" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    };

    function isFigcnBridgePlugin(entry) {
      if (!entry) return false;
      const name = String(entry.name || '');
      const pid = String((entry.runnable && entry.runnable.plugin_id) || entry.id || '');
      return /figcn\s*bridge/i.test(name) || pid === '1717895019938201274';
    }

    function isEditorPage() {
      return /\/(file|design|board|slides|proto)\//.test(location.pathname);
    }

    // ---- 动态获取 Figma 内部 PluginManager & Redux Store（零硬编码模块 ID，绕过 window.store 5秒延迟）----
    let cachedInternals = null;
    function getFigmaInternals() {
      if (cachedInternals && cachedInternals.pmClass && cachedInternals.realStore) {
        return cachedInternals;
      }
      try {
        const chunk = window.rspackChunk_figma_web_bundler;
        if (!Array.isArray(chunk)) return null;
        let req = null;
        chunk.push([['__figcn_pb_' + Date.now()], {}, (x) => { req = x; }]);
        if (!req || !req.m) return null;

        let pmModId = null;
        let storeModId = null;
        let localModId = null;
        for (const [, fn] of Object.entries(req.m)) {
          const s = String(fn);
          if (!pmModId || !storeModId) {
            if (s.includes('.instance.enqueue({mode:"run-forever"')) {
              const m = s.match(/([a-zA-Z0-9_$]+)\.[a-zA-Z0-9_$]+\.instance\.enqueue\(\{mode:"run-forever"/);
              if (m) {
                const imp = s.match(new RegExp(`\\b${m[1]}\\s*=\\s*[a-zA-Z0-9_$]+\\((\\d+)\\)`));
                if (imp) pmModId = imp[1];
              }
              const sm = s.match(/([a-zA-Z0-9_$]+)\.[a-zA-Z0-9_$]+\.getState\(\)/);
              if (sm) {
                const simp = s.match(new RegExp(`\\b${sm[1]}\\s*=\\s*[a-zA-Z0-9_$]+\\((\\d+)\\)`));
                if (simp) storeModId = simp[1];
              }
            }
          }
          if (!localModId && s.includes('pluginLocalFileId') && s.includes('Plugin not runnable')) {
            const lm = s.match(/pluginLocalFileId:([a-zA-Z0-9_$]+)/);
            if (lm) {
              const idxMatch = s.match(new RegExp(`\\b${lm[1]}\\s*&&\\s*\\([a-zA-Z0-9_$]+\\s*=\\s*([a-zA-Z0-9_$]+)\\[${lm[1]}\\]\\)`));
              if (idxMatch) {
                const hookMatch = s.match(new RegExp(`\\b${idxMatch[1]}\\s*=\\s*\\(0,([a-zA-Z0-9_$]+)\\.[a-zA-Z0-9_$]+\\)\\(\\)`));
                if (hookMatch) {
                  const limp = s.match(new RegExp(`\\b${hookMatch[1]}\\s*=\\s*[a-zA-Z0-9_$]+\\((\\d+)\\)`));
                  if (limp) localModId = limp[1];
                }
              }
            }
          }
          if (pmModId && storeModId && localModId) break;
        }
        if (!pmModId || !storeModId) return null;

        const pmMod = req(pmModId);
        const storeMod = req(storeModId);
        const localMod = localModId ? req(localModId) : null;
        let localAtomMod = null;
        let localAtomProp = null;
        const jotaiStores = [];
        if (localModId && req.m[localModId]) {
          try {
            const lSrc = String(req.m[localModId]);
            const am = lSrc.match(/\(0,([a-zA-Z0-9_$]+)\.[a-zA-Z0-9_$]+\)\(([a-zA-Z0-9_$]+)\.([a-zA-Z0-9_$]+)\)/);
            if (am) {
              const sImp = lSrc.match(new RegExp(`\\b${am[2]}\\s*=\\s*[a-zA-Z0-9_$]+\\((\\d+)\\)`));
              if (sImp) {
                localAtomMod = req(sImp[1]);
                localAtomProp = am[3];
                const sSrc = String(req.m[sImp[1]] || '');
                const jImp = sSrc.match(/[a-zA-Z0-9_$]+\((\d+)\)/);
                if (jImp) {
                  const importsJotai = new RegExp(`[\\w$]+\\(${jImp[1]}\\)`);
                  for (const [mid, mfn] of Object.entries(req.m)) {
                    const ms = String(mfn);
                    if (ms.length > 6000 || !importsJotai.test(ms)) continue;
                    try {
                      // 若运行时提供缓存，只读取已初始化的模块。
                      const mObj = req.c ? req.c[mid]?.exports : req(mid);
                      for (const v of Object.values(mObj || {})) {
                        if (v && typeof v === 'object' && typeof v.get === 'function' && typeof v.sub === 'function') {
                          if (!jotaiStores.includes(v)) jotaiStores.push(v);
                        }
                      }
                    } catch {}
                  }
                }
              }
            }
          } catch {}
        }
        const pmClass = Object.values(pmMod || {}).find(
          (v) => v && v.instance && typeof v.instance.enqueue === 'function'
        );
        const realStore = Object.values(storeMod || {}).find(
          (v) => v && typeof v.getState === 'function'
        );
        if (!pmClass || !realStore) return null;

        cachedInternals = { pmClass, realStore, localMod, localAtomMod, localAtomProp, jotaiStores, req };
        return cachedInternals;
      } catch {
        return null;
      }
    }

    function extractCommands(manifest) {
      const out = [];
      function walk(items, prefix) {
        if (!Array.isArray(items)) return;
        for (const item of items) {
          if (!item || item.separator) continue;
          const label = prefix ? `${prefix} / ${item.name || ''}` : (item.name || '');
          if (Array.isArray(item.menu) && item.menu.length) {
            walk(item.menu, label);
          } else if (typeof item.command === 'string' && label) {
            out.push({ name: label, command: item.command });
          }
        }
      }
      if (manifest && Array.isArray(manifest.menu)) {
        walk(manifest.menu, '');
      }
      return out;
    }

    function collectPlugins() {
      const internals = getFigmaInternals();
      if (!internals) return [];
      const state = internals.realStore.getState();
      if (!state) return [];

      const byId = new Map();

      function upsert(key, entry) {
        const existing = byId.get(key);
        if (!existing) {
          byId.set(key, entry);
          return;
        }
        if (!existing.icon && entry.icon) existing.icon = entry.icon;
        if (!existing.tagline && entry.tagline) existing.tagline = entry.tagline;
        if (!existing.commands.length && entry.commands.length) existing.commands = entry.commands;
        if (entry.isInstalled) existing.isInstalled = true;
        if (entry.hasRun) existing.hasRun = true;
        if (entry.isLocal) {
          existing.isLocal = true;
          existing.runnable = entry.runnable;
        }
      }

      // 1. 已安装 / 已收藏插件
      const installed = (state.installedPluginVersions && state.installedPluginVersions.plugins) || {};
      for (const [id, v] of Object.entries(installed)) {
        if (!v || v.is_widget) continue;
        const name = (v.name || (v.manifest && v.manifest.name) || '').trim();
        if (!name) continue;
        upsert(String(v.plugin_id || id), {
          id: String(v.plugin_id || id),
          name,
          tagline: v.tagline || '',
          icon: v.redirect_icon_url || v.direct_icon_url || '',
          commands: extractCommands(v.manifest),
          isInstalled: true,
          hasRun: true,
          isLocal: false,
          runnable: v,
        });
      }

      // 2. 已发布 / 最近运行社区插件
      const sources = [state.publishedPlugins, state.fetchedPlugins];
      for (const src of sources) {
        if (!src || typeof src !== 'object') continue;
        for (const [id, p] of Object.entries(src)) {
          if (!p || p.is_widget) continue;
          const verMap = p.versions || {};
          const ver = (p.current_plugin_version_id && verMap[p.current_plugin_version_id]) || Object.values(verMap)[0];
          if (!ver) continue;
          const name = (ver.name || (ver.manifest && ver.manifest.name) || p.name || '').trim();
          if (!name) continue;
          const hasRun = !!p.current_user_has_run;
          const isInst = !!installed[id];
          if (!hasRun && !isInst && !isPinned(String(ver.plugin_id || id))) continue;
          upsert(String(ver.plugin_id || id), {
            id: String(ver.plugin_id || id),
            name,
            tagline: ver.tagline || '',
            icon: ver.redirect_icon_url || ver.direct_icon_url || '',
            commands: extractCommands(ver.manifest),
            isInstalled: isInst,
            hasRun,
            isLocal: false,
            runnable: ver,
          });
        }
      }

      // 3. 本地开发插件（例如 FigCN Bridge）
      function addLocalCandidate(lp, mapKey, fromLocalAtom) {
        if (!lp || typeof lp !== 'object' || lp.is_widget) return;
        const manifest = lp.manifest;
        if (!manifest || typeof manifest !== 'object' || manifest.containsWidget) return;
        const fileId = lp.localFileId ?? lp.local_file_id ?? (fromLocalAtom ? mapKey : null);
        if (!fromLocalAtom && fileId == null && !lp.isLocal && !lp.localFilePath && !lp.local_file_path) return;
        const name = (lp.name || manifest.name || '').trim();
        if (!name) return;
        const lid = fileId != null
          ? `local:${fileId}`
          : (lp.plugin_id ? String(lp.plugin_id) : `local:${name}`);
        upsert(lid, {
          id: lid,
          name,
          tagline: '本地开发插件',
          icon: lp.redirect_icon_url || lp.direct_icon_url || '',
          commands: extractCommands(manifest),
          isInstalled: true,
          hasRun: true,
          isLocal: true,
          runnable: lp,
        });
      }

      function scanLocalContainer(obj, fromLocalAtom) {
        if (!obj || typeof obj !== 'object') return;
        if (obj.manifest && (fromLocalAtom || obj.localFileId != null || obj.local_file_id != null || obj.isLocal || obj.localFilePath)) {
          addLocalCandidate(obj, null, fromLocalAtom);
          return;
        }
        if (obj instanceof Map) {
          for (const [k, v] of obj.entries()) addLocalCandidate(v, k, fromLocalAtom);
        } else if (Array.isArray(obj)) {
          for (const it of obj) addLocalCandidate(it, null, fromLocalAtom);
        } else {
          for (const [k, v] of Object.entries(obj)) addLocalCandidate(v, k, fromLocalAtom);
        }
      }

      // 3a. 通过 Figma 全局 Jotai Store 直接读取 localPlugins Atom（已验证可秒开本地开发插件）
      try {
        const atomObj = internals.localAtomMod && internals.localAtomProp
          ? internals.localAtomMod[internals.localAtomProp]
          : null;
        if (atomObj && Array.isArray(internals.jotaiStores)) {
          for (const st of internals.jotaiStores) {
            try {
              const val = st.get(atomObj);
              if (val && typeof val === 'object') scanLocalContainer(val, true);
            } catch {}
          }
        }
      } catch {}

      // 3b. 只读取对象。零参数导出可能是 Hook 或有副作用的命令。
      for (const mod of [internals.localAtomMod, internals.localMod]) {
        if (!mod || typeof mod !== 'object') continue;
        try {
          for (const exp of Object.values(mod)) {
            if (exp && typeof exp === 'object') scanLocalContainer(exp, false);
          }
        } catch {}
      }

      // 3c. 回退：扫描 Redux state 中两层以内的本地插件集合
      try {
        for (const [k, val] of Object.entries(state)) {
          if (!val || typeof val !== 'object') continue;
          if (/plugin/i.test(k)) {
            scanLocalContainer(val, false);
            for (const sub of Object.values(val)) {
              if (sub && typeof sub === 'object') scanLocalContainer(sub, false);
            }
          }
        }
      } catch {}

      return Array.from(byId.values()).sort((a, b) => {
        if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
        if (a.isInstalled !== b.isInstalled) return a.isInstalled ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
      });
    }

    function getPinnedIds() {
      if (!Array.isArray(userState.plugin_sidebar_pins)) {
        userState.plugin_sidebar_pins = [];
      }
      return userState.plugin_sidebar_pins;
    }

    function isPinned(id) {
      return getPinnedIds().includes(id);
    }

    function togglePin(id, name) {
      const pins = getPinnedIds();
      const idx = pins.indexOf(id);
      if (idx >= 0) {
        pins.splice(idx, 1);
        showToast(`已从快捷栏移除「${name || '插件'}」`);
      } else {
        pins.push(id);
        showToast(`已添加到右侧快捷栏「${name || '插件'}」`);
      }
      persistState();
      renderSidebar();
      refreshToolsPanelPinButtons();
    }

    function movePin(id, delta) {
      const pins = getPinnedIds();
      const idx = pins.indexOf(id);
      if (idx < 0) return;
      const target = delta === 'top' ? 0 : Math.max(0, Math.min(pins.length - 1, idx + delta));
      if (target === idx) return;
      pins.splice(idx, 1);
      pins.splice(target, 0, id);
      persistState();
      renderSidebar();
    }

    let toastTimer = null;
    function showToast(text) {
      let el = document.getElementById('figcn-pb-toast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'figcn-pb-toast';
        document.body.appendChild(el);
      }
      el.textContent = text;
      el.classList.add('is-show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.remove('is-show'), 1800);
    }

    function launchPlugin(entry, command) {
      const internals = getFigmaInternals();
      if (!internals) {
        showToast('Figma 插件引擎尚未就绪，请稍后再试');
        return false;
      }
      const state = internals.realStore.getState();
      const openFileKey = state && state.openFile && state.openFile.key;
      if (!openFileKey) {
        showToast('请先打开一个 Figma 设计文件');
        return false;
      }
      try {
        internals.pmClass.instance.enqueue({
          mode: 'run-forever',
          runPluginArgs: {
            plugin: entry.runnable,
            command: command || '',
            queryMode: false,
            openFileKey,
            isWidget: false,
            runMode: 'default',
            triggeredFrom: 'menu',
          },
        });
        return true;
      } catch (e) {
        console.warn('[FigCN] 直接启动插件失败:', e);
        showToast(`启动「${entry.name}」失败`);
        return false;
      }
    }

    // ---- 悬浮气泡 ----
    let tooltipEl = null;
    function ensureTooltip() {
      if (tooltipEl) return tooltipEl;
      tooltipEl = document.createElement('div');
      tooltipEl.id = 'figcn-pb-tooltip';
      document.body.appendChild(tooltipEl);
      return tooltipEl;
    }

    function showTooltip(anchor, title, sub) {
      const tt = ensureTooltip();
      tt.innerHTML = '';
      const tDiv = document.createElement('div');
      tDiv.textContent = title;
      tt.appendChild(tDiv);
      if (sub) {
        const sDiv = document.createElement('div');
        sDiv.className = 'figcn-pb-tt-sub';
        sDiv.textContent = sub;
        tt.appendChild(sDiv);
      }
      tt.style.display = 'block';
      const rect = anchor.getBoundingClientRect();
      const ttRect = tt.getBoundingClientRect();
      const left = Math.max(8, rect.left - ttRect.width - 8);
      const top = Math.max(8, Math.min(window.innerHeight - ttRect.height - 8, rect.top + (rect.height - ttRect.height) / 2));
      tt.style.left = `${left}px`;
      tt.style.top = `${top}px`;
    }

    function hideTooltip() {
      if (tooltipEl) tooltipEl.style.display = 'none';
    }

    // ---- 浮层（插件选择器 / 子命令 / 右键菜单 / FigCN Bridge 安装引导与状态控制）----
    let pickerEl = null;
    let submenuEl = null;
    let ctxEl = null;
    let bridgeGuideEl = null;
    let bridgePanelEl = null;
    let pickerSearchQuery = '';

    let mcpHealth = { enabled: false, bridgeConnected: false, bridgeInfo: null };
    let bridgeTucked = true;
    let bridgeAllowRealClose = false;

    const bridgeCloseSelector = 'button[data-figcn-tuck-patched="1"], button[aria-label*="Close" i], button[aria-label*="关闭"], button[data-tooltip*="Close" i], button[data-tooltip*="关闭"]';
    let bridgePatch = null;

    function findBridgePluginWindow() {
      for (const iframe of document.querySelectorAll('iframe')) {
        if (!iframe.isConnected || !iframe.offsetWidth || !iframe.offsetHeight ||
            getComputedStyle(iframe).visibility === 'hidden') continue;
        let cur = iframe.parentElement;
        for (let depth = 0; depth < 12 && cur && cur !== document.body; depth++, cur = cur.parentElement) {
          if (cur.id.startsWith('figcn-')) break;
          const r = cur.getBoundingClientRect();
          if (r.width > 540 || r.height > 680) break;
          if (r.width < 120 || r.height < 40) continue;
          // 只检查包含关闭按钮的最近浮窗，避免跨到多个插件共用的父容器。
          if (!cur.querySelector(bridgeCloseSelector)) continue;
          if (cur.querySelectorAll('iframe').length !== 1) break;
          for (const el of cur.querySelectorAll('span, div, p, h1, h2, h3, h4')) {
            if (!el.childElementCount && el.textContent.trim() === 'FigCN Bridge' &&
                el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden') return cur;
          }
          break;
        }
      }
      return null;
    }

    function positionDockedBridgeWindow(win) {
      const bar = document.getElementById('figcn-plugin-bar');
      if (!bar || !win) return;
      const bRect = bar.getBoundingClientRect();
      const rightPx = Math.max(60, Math.round(window.innerWidth - bRect.left + 10));
      const topPx = Math.max(52, Math.round(bRect.top));
      win.style.setProperty('--figcn-bridge-right', `${rightPx}px`, 'important');
      win.style.setProperty('--figcn-bridge-top', `${topPx}px`, 'important');
    }

    function clearBridgePatch() {
      if (!bridgePatch) return;
      const { win, button, labels, observer } = bridgePatch;
      bridgePatch = null;
      observer.disconnect();
      button.removeEventListener('click', onBridgeClose, true);
      delete button.dataset.figcnTuckPatched;
      for (const [name, original, patched] of labels) {
        // Figma 可能已经为新插件写入了自己的提示。
        if (button.getAttribute(name) !== patched) continue;
        if (original === null) button.removeAttribute(name);
        else button.setAttribute(name, original);
      }
      delete win.dataset.figcnBridgeTucked;
      if (win.dataset.figcnBridgeDocked === '1') {
        delete win.dataset.figcnBridgeDocked;
        win.style.removeProperty('--figcn-bridge-right');
        win.style.removeProperty('--figcn-bridge-top');
      }
    }

    function onBridgeClose(e) {
      if (bridgeAllowRealClose) return;
      // 同一事件循环内切换插件时，DOM 观察器可能尚未运行。
      if (!bridgePatch || bridgePatch.win !== findBridgePluginWindow() ||
          bridgePatch.win.querySelector(bridgeCloseSelector) !== e.currentTarget) {
        clearBridgePatch();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      bridgeTucked = true;
      syncBridgeWindowTuck();
      updateBridgeStatusDot();
    }

    function patchBridgeCloseButton(win) {
      const button = win && win.querySelector(bridgeCloseSelector);
      if (bridgePatch && bridgePatch.win === win && bridgePatch.button === button) return;
      clearBridgePatch();
      if (!button) return;
      const labels = ['aria-label', 'data-tooltip', 'title'].map(name => [
        name, button.getAttribute(name),
        name === 'title' ? '收起到侧边栏（保持 AI MCP 运行）' : '收起到侧边栏',
      ]);
      const observer = new MutationObserver(syncBridgeWindowTuck);
      bridgePatch = { win, button, labels, observer };
      button.dataset.figcnTuckPatched = '1';
      for (const [name, , value] of labels) button.setAttribute(name, value);
      button.addEventListener('click', onBridgeClose, true);
      observer.observe(win, { childList: true, characterData: true, subtree: true });
    }

    function syncBridgeWindowTuck() {
      const win = findBridgePluginWindow();
      patchBridgeCloseButton(win);
      const bridgeBtn = document.querySelector('#figcn-plugin-bar .figcn-pb-bridge');
      if (!win) {
        if (bridgeBtn) bridgeBtn.classList.remove('is-active');
        return false;
      }
      if (bridgeTucked) {
        if (win.dataset.figcnBridgeDocked === '1') {
          delete win.dataset.figcnBridgeDocked;
          win.style.removeProperty('--figcn-bridge-right');
          win.style.removeProperty('--figcn-bridge-top');
        }
        if (win.dataset.figcnBridgeTucked !== '1') {
          win.dataset.figcnBridgeTucked = '1';
        }
        if (bridgeBtn) bridgeBtn.classList.remove('is-active');
      } else {
        if (win.dataset.figcnBridgeTucked === '1') {
          delete win.dataset.figcnBridgeTucked;
        }
        win.dataset.figcnBridgeDocked = '1';
        positionDockedBridgeWindow(win);
        if (bridgeBtn) bridgeBtn.classList.add('is-active');
      }
      return true;
    }

    function stopBridgePluginWindow() {
      const win = findBridgePluginWindow();
      if (!win) return false;
      const closeBtn = win.querySelector(bridgeCloseSelector);
      if (closeBtn) {
        bridgeAllowRealClose = true;
        try {
          closeBtn.click();
        } finally {
          setTimeout(() => { bridgeAllowRealClose = false; }, 100);
        }
        return true;
      }
      return false;
    }

    function updateBridgeStatusDot() {
      const dot = document.querySelector('#figcn-plugin-bar .figcn-pb-status-dot');
      if (!dot) return;
      const winAlive = !!findBridgePluginWindow();
      dot.classList.toggle('is-connected', winAlive && !!mcpHealth.bridgeConnected);
      dot.classList.toggle('is-running', winAlive && !mcpHealth.bridgeConnected);
    }

    async function pollMcpHealth() {
      if (!isEditorPage()) return;
      try {
        const resp = await fetch('/__figcn__/mcp-health', { cache: 'no-store' });
        if (resp && resp.ok) {
          mcpHealth = await resp.json();
        }
      } catch {}
      syncBridgeWindowTuck();
      updateBridgeStatusDot();
    }

    function closeAllPopovers() {
      if (pickerEl) pickerEl.classList.remove('is-open');
      if (submenuEl) submenuEl.classList.remove('is-open');
      if (ctxEl) ctxEl.classList.remove('is-open');
      if (bridgeGuideEl) bridgeGuideEl.classList.remove('is-open');
      if (bridgePanelEl) bridgePanelEl.classList.remove('is-open');
      const addBtn = document.querySelector('#figcn-plugin-bar .figcn-pb-add');
      if (addBtn) addBtn.classList.remove('is-active');
    }

    function openBridgeControlPanel(anchor) {
      closeAllPopovers();
      hideTooltip();
      if (!bridgePanelEl) {
        bridgePanelEl = document.createElement('div');
        bridgePanelEl.id = 'figcn-bridge-panel';
        document.body.appendChild(bridgePanelEl);
      }
      const connected = !!mcpHealth.bridgeConnected;
      const info = mcpHealth.bridgeInfo || {};
      const statusCls = connected ? 'is-connected' : 'is-running';
      const statusText = connected
        ? '● AI MCP 已连接'
        : (mcpHealth.enabled ? '● 正在连接本地 MCP…' : '● 未开启 AI MCP 服务');

      const detailLines = [];
      if (connected) {
        if (info.fileName) detailLines.push(`画布：${info.fileName}`);
        if (info.pageName) detailLines.push(`页面：${info.pageName}`);
        detailLines.push(`模式：${info.readOnly ? '只读保护已开启' : '可读写画布'}`);
      } else if (!mcpHealth.enabled) {
        detailLines.push('请在 FigCN 客户端「设置 → AI MCP」中开启本地 MCP 服务后重启代理。');
      } else {
        detailLines.push('FigCN Bridge 已在侧边栏后台运行，正在握手本地 MCP 服务…');
      }

      bridgePanelEl.innerHTML = `
        <div class="figcn-bg-head">
          ${PB_ICONS.figcnLogo}
          <div>
            <div class="figcn-bg-title">FigCN Bridge</div>
            <div class="figcn-bg-sub">已整合收纳至侧边栏运行</div>
          </div>
        </div>
        <div class="figcn-bp-status ${statusCls}">${statusText}</div>
        <div class="figcn-bp-info">${detailLines.join('<br>')}</div>
        <div class="figcn-bp-actions">
          <button type="button" class="figcn-bp-btn figcn-bp-toggle">${bridgeTucked ? '展开原浮窗' : '收纳回侧边栏'}</button>
          <button type="button" class="figcn-bp-btn is-danger figcn-bp-stop">停止 Bridge</button>
        </div>
      `;

      const toggleBtn = bridgePanelEl.querySelector('.figcn-bp-toggle');
      const stopBtn = bridgePanelEl.querySelector('.figcn-bp-stop');
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          bridgeTucked = !bridgeTucked;
          syncBridgeWindowTuck();
          closeAllPopovers();
          showToast(bridgeTucked ? 'FigCN Bridge 已收纳回侧边栏' : '已展开 FigCN Bridge 原浮窗');
        };
      }
      if (stopBtn) {
        stopBtn.onclick = () => {
          closeAllPopovers();
          const stopped = stopBridgePluginWindow();
          if (stopped) {
            bridgeTucked = true;
            showToast('已停止 FigCN Bridge');
            setTimeout(pollMcpHealth, 400);
          } else {
            showToast('未检测到运行中的 FigCN Bridge 窗口');
          }
        };
      }

      bridgePanelEl.classList.add('is-open');
      positionLeftOfAnchor(bridgePanelEl, anchor);
    }

    function openBridgeInstallGuide(anchor) {
      closeAllPopovers();
      hideTooltip();
      if (!bridgeGuideEl) {
        bridgeGuideEl = document.createElement('div');
        bridgeGuideEl.id = 'figcn-bridge-guide';
        document.body.appendChild(bridgeGuideEl);
      }
      const manifestPath = isMac
        ? '~/.figcn/plugin-bridge/manifest.json'
        : '%USERPROFILE%\\.figcn\\plugin-bridge\\manifest.json';
      const shortcutTip = isMac
        ? '在文件弹窗按 ⌘⇧G 粘贴路径回车即可选中'
        : '在文件弹窗地址栏粘贴路径回车即可选中';

      bridgeGuideEl.innerHTML = `
        <div class="figcn-bg-head">
          ${PB_ICONS.figcnLogo}
          <div>
            <div class="figcn-bg-title">尚未导入 FigCN Bridge</div>
            <div class="figcn-bg-sub">仅需导入一次，后续点击图标即可 0ms 秒开</div>
          </div>
        </div>
        <div class="figcn-bg-steps">
          <div>1. 打开 Figma 菜单「<b>插件 → 开发 → 导入清单中的插件…</b>」</div>
          <div>2. 选择本地清单文件（${shortcutTip}）：</div>
          <div class="figcn-bg-path">${manifestPath}</div>
          <div>3. 导入后，点击右侧 <b>FigCN Bridge</b> 图标即可一键连 AI MCP</div>
        </div>
        <div class="figcn-bg-actions">
          <button type="button" class="figcn-bg-btn figcn-bg-copy">复制清单路径</button>
          <button type="button" class="figcn-bg-btn is-ghost figcn-bg-close">知道了</button>
        </div>
      `;

      const copyBtn = bridgeGuideEl.querySelector('.figcn-bg-copy');
      const closeBtn = bridgeGuideEl.querySelector('.figcn-bg-close');
      if (copyBtn) {
        copyBtn.onclick = () => {
          const text = manifestPath;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(() => {});
          }
          copyBtn.textContent = '已复制路径 ✓';
          showToast('已复制 manifest.json 路径');
          setTimeout(() => { copyBtn.textContent = '复制清单路径'; }, 1600);
        };
      }
      if (closeBtn) {
        closeBtn.onclick = () => closeAllPopovers();
      }
      bridgeGuideEl.classList.add('is-open');
      positionLeftOfAnchor(bridgeGuideEl, anchor);
    }

    function positionLeftOfAnchor(el, anchor) {
      const aRect = anchor.getBoundingClientRect();
      const w = el.offsetWidth || 260;
      const h = el.offsetHeight || 200;
      const left = Math.max(8, aRect.left - w - 10);
      const top = Math.max(52, Math.min(window.innerHeight - h - 12, aRect.top));
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    }

    function openSubmenu(entry, anchor) {
      closeAllPopovers();
      hideTooltip();
      if (!submenuEl) {
        submenuEl = document.createElement('div');
        submenuEl.id = 'figcn-plugin-submenu';
        document.body.appendChild(submenuEl);
      }
      submenuEl.innerHTML = '';
      const title = document.createElement('div');
      title.className = 'figcn-pm-title';
      title.textContent = pluginLabel(entry);
      submenuEl.appendChild(title);

      for (const cmd of entry.commands) {
        const btn = document.createElement('button');
        btn.className = 'figcn-pm-item';
        btn.textContent = cmd.name;
        btn.onclick = () => {
          closeAllPopovers();
          launchPlugin(entry, cmd.command);
        };
        submenuEl.appendChild(btn);
      }
      submenuEl.classList.add('is-open');
      positionLeftOfAnchor(submenuEl, anchor);
    }

    function openContextMenu(entry, anchor) {
      closeAllPopovers();
      hideTooltip();
      if (!ctxEl) {
        ctxEl = document.createElement('div');
        ctxEl.id = 'figcn-plugin-ctx';
        document.body.appendChild(ctxEl);
      }
      ctxEl.innerHTML = '';
      const title = document.createElement('div');
      title.className = 'figcn-pm-title';
      title.textContent = pluginLabel(entry);
      ctxEl.appendChild(title);

      const items = [
        { label: '立即运行', action: () => launchPlugin(entry, entry.commands[0]?.command || '') },
        { label: '移到最前', action: () => movePin(entry.id, 'top') },
        { label: '上移一位', action: () => movePin(entry.id, -1) },
        { label: '下移一位', action: () => movePin(entry.id, 1) },
        { label: '从快捷栏移除', danger: true, action: () => togglePin(entry.id, entry.name) },
      ];
      for (const it of items) {
        const btn = document.createElement('button');
        btn.className = 'figcn-pm-item' + (it.danger ? ' is-danger' : '');
        btn.textContent = it.label;
        btn.onclick = () => {
          closeAllPopovers();
          it.action();
        };
        ctxEl.appendChild(btn);
      }
      ctxEl.classList.add('is-open');
      positionLeftOfAnchor(ctxEl, anchor);
    }

    refreshOpenPicker = () => {
      const list = document.querySelector('#figcn-plugin-picker.is-open .figcn-pp-list');
      if (list) renderPickerList(list);
    };

    function renderPickerList(listEl) {
      const plugins = collectPlugins();
      const q = pickerSearchQuery.trim().toLowerCase();
      const filtered = q
        ? plugins.filter(p => {
            const entry = catalogEntry(p);
            return [p.name, p.tagline, entry?.zh, entry?.shortZh, ...(entry?.keywords || [])]
              .some(value => value && value.toLowerCase().includes(q));
          })
        : plugins;

      listEl.innerHTML = '';
      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'figcn-pp-empty';
        empty.textContent = plugins.length
          ? '未找到匹配的插件'
          : '暂无已安装或最近使用的插件\n也可在左侧「工具」中点击插件右侧固定按钮';
        listEl.appendChild(empty);
        return;
      }

      for (const p of filtered) {
        const row = document.createElement('div');
        row.className = 'figcn-pp-row';

        if (p.icon) {
          const img = document.createElement('img');
          img.className = 'figcn-pp-icon';
          img.src = p.icon;
          img.alt = p.name;
          row.appendChild(img);
        } else {
          const fb = document.createElement('div');
          fb.className = 'figcn-pb-fallback' + (p.isLocal ? ' is-local' : '');
          fb.style.width = '22px';
          fb.style.height = '22px';
          fb.style.flexShrink = '0';
          fb.innerHTML = p.isLocal ? PB_ICONS.code : (p.name.slice(0, 1).toUpperCase() || 'P');
          row.appendChild(fb);
        }

        const meta = document.createElement('div');
        meta.className = 'figcn-pp-meta';
        const nameEl = document.createElement('div');
        nameEl.className = 'figcn-pp-name';
        nameEl.textContent = pluginLabel(p);
        meta.appendChild(nameEl);
        if (p.isLocal || p.tagline || catalogEntry(p)) {
          const tagEl = document.createElement('div');
          tagEl.className = 'figcn-pp-tag';
          tagEl.textContent = p.isLocal ? '本地开发插件' : catalogEntry(p)?.shortZh || p.tagline;
          meta.appendChild(tagEl);
        }
        row.appendChild(meta);

        const isBridge = isFigcnBridgePlugin(p);
        const pinned = isBridge || isPinned(p.id);
        const pinBtn = document.createElement('button');
        pinBtn.className = 'figcn-pp-pin' + (pinned ? ' is-pinned' : '');
        pinBtn.textContent = isBridge ? '常驻置顶' : (pinned ? '已固定' : '+ 固定');
        if (isBridge) {
          pinBtn.style.opacity = '0.72';
          pinBtn.style.cursor = 'default';
          pinBtn.onclick = (e) => e.stopPropagation();
        } else {
          pinBtn.onclick = (e) => {
            e.stopPropagation();
            togglePin(p.id, p.name);
            renderPickerList(listEl);
            const cnt = pickerEl && pickerEl.querySelector('.figcn-pp-count');
            if (cnt) cnt.textContent = `已固定 ${getPinnedIds().length} 个`;
          };
        }
        row.appendChild(pinBtn);

        row.onclick = () => {
          closeAllPopovers();
          launchPlugin(p, p.commands.length === 1 ? p.commands[0].command : '');
        };

        listEl.appendChild(row);
      }
    }

    function togglePicker(anchor) {
      if (pickerEl && pickerEl.classList.contains('is-open')) {
        closeAllPopovers();
        return;
      }
      closeAllPopovers();
      hideTooltip();
      if (!pickerEl) {
        pickerEl = document.createElement('div');
        pickerEl.id = 'figcn-plugin-picker';
        pickerEl.addEventListener('wheel', (e) => {
          e.stopPropagation();
        }, { passive: true });
        document.body.appendChild(pickerEl);
      }
      pickerEl.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'figcn-pp-head';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = '常用插件管理';
      const countSpan = document.createElement('span');
      countSpan.className = 'figcn-pp-count';
      countSpan.textContent = `已固定 ${getPinnedIds().length} 个`;
      head.appendChild(titleSpan);
      head.appendChild(countSpan);
      pickerEl.appendChild(head);

      const input = document.createElement('input');
      input.className = 'figcn-pp-search';
      input.type = 'text';
      input.placeholder = '搜索已安装 / 最近使用 / 本地插件…';
      input.value = pickerSearchQuery;
      pickerEl.appendChild(input);

      const listEl = document.createElement('div');
      listEl.className = 'figcn-pp-list';
      listEl.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        listEl.scrollTop += e.deltaY;
      }, { passive: false });
      pickerEl.appendChild(listEl);

      input.addEventListener('input', () => {
        pickerSearchQuery = input.value;
        renderPickerList(listEl);
      });

      renderPickerList(listEl);
      pickerEl.classList.add('is-open');
      anchor.classList.add('is-active');
      positionLeftOfAnchor(pickerEl, anchor);
      setTimeout(() => input.focus(), 20);
    }

    // ---- 动态紧贴右侧属性面板边缘 ----
    function computeRightOffset() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let bestLeft = vw;

      const selectors = [
        '[data-testid="properties-panel"]',
        '[class*="properties_panel--propertiesPanel"]',
        '[class*="right_panel--"]',
        'aside',
      ];
      for (const sel of selectors) {
        const nodes = document.querySelectorAll(sel);
        for (const el of nodes) {
          if (el.id && el.id.startsWith('figcn-')) continue;
          const r = el.getBoundingClientRect();
          if (r.width >= 200 && r.width <= 520 && r.height >= vh * 0.45 && r.right >= vw - 6 && r.left > vw * 0.5) {
            if (r.left < bestLeft) bestLeft = r.left;
          }
        }
      }
      if (bestLeft < vw) {
        return Math.max(10, Math.round(vw - bestLeft + 8));
      }
      return 10;
    }

    function updateSidebarPosition() {
      const bar = document.getElementById('figcn-plugin-bar');
      if (!bar) return;
      const rightPx = computeRightOffset();
      bar.style.right = `${rightPx}px`;
    }

    // ---- 渲染右侧插件侧边栏 ----
    let lastRenderedSig = '';
    function computePinnedSignature(pinnedEntries) {
      return `${userState.plugin_sidebar_collapsed ? '1' : '0'}|${pinnedEntries.map((e) => `${e.id}:${e.icon}`).join(',')}`;
    }

    function renderSidebar(snapshot) {
      const existing = document.getElementById('figcn-plugin-bar');
      if (!isEditorPage()) {
        if (existing) existing.remove();
        closeAllPopovers();
        lastRenderedSig = '';
        return;
      }

      const bar = existing || document.createElement('div');
      bar.id = 'figcn-plugin-bar';
      bar.classList.toggle('is-collapsed', !!userState.plugin_sidebar_collapsed);
      bar.innerHTML = '';

      if (userState.plugin_sidebar_collapsed) {
        lastRenderedSig = '1|';
        const expandBtn = document.createElement('button');
        expandBtn.className = 'figcn-pb-ctrl';
        expandBtn.innerHTML = PB_ICONS.expand;
        expandBtn.addEventListener('mouseenter', () => showTooltip(expandBtn, '展开常用插件栏'));
        expandBtn.addEventListener('mouseleave', hideTooltip);
        expandBtn.onclick = () => {
          hideTooltip();
          userState.plugin_sidebar_collapsed = false;
          persistState();
          renderSidebar();
        };
        bar.appendChild(expandBtn);
        if (!existing) document.body.appendChild(bar);
        updateSidebarPosition();
        return;
      }

      const plugins = snapshot ?? collectPlugins();
      const bridgeEntry = plugins.find((p) => isFigcnBridgePlugin(p)) || null;
      const byId = new Map(plugins.map((p) => [p.id, p]));
      const pinnedEntries = getPinnedIds()
        .map((id) => byId.get(id))
        .filter((e) => e && !isFigcnBridgePlugin(e));
      lastRenderedSig = `${bridgeEntry ? 'B1' : 'B0'}|${computePinnedSignature(pinnedEntries)}`;

      // 顶部常驻：FigCN Bridge（所有用户固定置顶，不可删除；启动后自动收纳进侧边栏）
      const bridgeBtn = document.createElement('button');
      bridgeBtn.className = 'figcn-pb-item figcn-pb-bridge';
      bridgeBtn.innerHTML = PB_ICONS.figcnLogo + '<span class="figcn-pb-status-dot"></span>';
      bridgeBtn.addEventListener('mouseenter', () => {
        const winAlive = !!findBridgePluginWindow();
        const sub = !bridgeEntry
          ? '尚未导入 · 点击查看 3 步快速导入引导'
          : (winAlive
            ? (bridgeTucked
              ? (mcpHealth.bridgeConnected ? '● AI MCP 已连接 · 点击展开完整界面' : '后台运行中 · 点击展开完整界面')
              : '点击收纳回侧边栏')
            : '点击 0ms 秒开 FigCN Bridge');
        showTooltip(bridgeBtn, 'FigCN Bridge', sub);
      });
      bridgeBtn.addEventListener('mouseleave', hideTooltip);
      bridgeBtn.onclick = (e) => {
        e.stopPropagation();
        const latestBridge = collectPlugins().find((p) => isFigcnBridgePlugin(p));
        if (!latestBridge) {
          openBridgeInstallGuide(bridgeBtn);
          return;
        }
        const win = findBridgePluginWindow();
        if (win) {
          closeAllPopovers();
          bridgeTucked = !bridgeTucked;
          syncBridgeWindowTuck();
          updateBridgeStatusDot();
          return;
        }
        closeAllPopovers();
        bridgeTucked = false;
        if (launchPlugin(latestBridge, '')) {
          // 窗口一挂载立刻停靠到侧边栏左侧；点画布空白处自动收纳回侧边栏
          let tries = 0;
          const dockTimer = setInterval(() => {
            tries++;
            if (syncBridgeWindowTuck() || tries >= 25) {
              clearInterval(dockTimer);
              updateBridgeStatusDot();
            }
          }, 80);
          setTimeout(pollMcpHealth, 800);
        }
      };
      bridgeBtn.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const win = findBridgePluginWindow();
        if (!win) return;
        closeAllPopovers();
        hideTooltip();
        if (!ctxEl) {
          ctxEl = document.createElement('div');
          ctxEl.id = 'figcn-plugin-ctx';
          document.body.appendChild(ctxEl);
        }
        ctxEl.innerHTML = '';
        const title = document.createElement('div');
        title.className = 'figcn-pm-title';
        title.textContent = 'FigCN Bridge';
        ctxEl.appendChild(title);

        const toggleItem = document.createElement('button');
        toggleItem.className = 'figcn-pm-item';
        toggleItem.textContent = bridgeTucked ? '展开完整界面' : '收起到侧边栏';
        toggleItem.onclick = () => {
          closeAllPopovers();
          bridgeTucked = !bridgeTucked;
          syncBridgeWindowTuck();
        };
        ctxEl.appendChild(toggleItem);

        const stopItem = document.createElement('button');
        stopItem.className = 'figcn-pm-item is-danger';
        stopItem.textContent = '停止 FigCN Bridge';
        stopItem.onclick = () => {
          closeAllPopovers();
          if (stopBridgePluginWindow()) {
            bridgeTucked = true;
            showToast('已停止 FigCN Bridge');
            setTimeout(pollMcpHealth, 350);
          }
        };
        ctxEl.appendChild(stopItem);

        ctxEl.classList.add('is-open');
        positionLeftOfAnchor(ctxEl, bridgeBtn);
      };
      bar.appendChild(bridgeBtn);
      updateBridgeStatusDot();

      const topSep = document.createElement('span');
      topSep.className = 'figcn-pb-sep';
      bar.appendChild(topSep);

      if (pinnedEntries.length > 0) {
        const listEl = document.createElement('div');
        listEl.className = 'figcn-pb-list';
        listEl.addEventListener('wheel', (e) => {
          if (listEl.scrollHeight > listEl.clientHeight) {
            e.preventDefault();
            e.stopPropagation();
            listEl.scrollTop += e.deltaY;
          }
        }, { passive: false });

        for (const entry of pinnedEntries) {
          const btn = document.createElement('button');
          btn.className = 'figcn-pb-item';
          if (entry.icon) {
            const img = document.createElement('img');
            img.src = entry.icon;
            img.alt = entry.name;
            btn.appendChild(img);
          } else {
            const fb = document.createElement('div');
            fb.className = 'figcn-pb-fallback' + (entry.isLocal ? ' is-local' : '');
            fb.innerHTML = entry.isLocal ? PB_ICONS.code : (entry.name.slice(0, 1).toUpperCase() || 'P');
            btn.appendChild(fb);
          }
          if (entry.commands.length > 1) {
            const dot = document.createElement('span');
            dot.className = 'figcn-pb-subdot';
            btn.appendChild(dot);
          }

          btn.addEventListener('mouseenter', () => {
            const sub = entry.commands.length > 1
              ? `点击选择 ${entry.commands.length} 个子命令 · 右键管理`
              : (entry.isLocal ? '本地开发插件 · 右键管理' : '点击秒开 · 右键管理');
            showTooltip(btn, pluginLabel(entry), sub);
          });
          btn.addEventListener('mouseleave', hideTooltip);
          btn.onclick = (e) => {
            e.stopPropagation();
            if (entry.commands.length > 1) {
              openSubmenu(entry, btn);
            } else {
              closeAllPopovers();
              launchPlugin(entry, entry.commands.length === 1 ? entry.commands[0].command : '');
            }
          };
          btn.oncontextmenu = (e) => {
            e.preventDefault();
            e.stopPropagation();
            openContextMenu(entry, btn);
          };

          listEl.appendChild(btn);
        }

        bar.appendChild(listEl);

        const sep = document.createElement('span');
        sep.className = 'figcn-pb-sep';
        bar.appendChild(sep);
      }

      const addBtn = document.createElement('button');
      addBtn.className = 'figcn-pb-ctrl figcn-pb-add';
      addBtn.innerHTML = PB_ICONS.plus;
      addBtn.addEventListener('mouseenter', () => {
        showTooltip(
          addBtn,
          '添加 / 管理常用插件',
          pinnedEntries.length ? `已固定 ${pinnedEntries.length} 个` : '也可在左侧「工具」栏直接固定'
        );
      });
      addBtn.addEventListener('mouseleave', hideTooltip);
      addBtn.onclick = (e) => {
        e.stopPropagation();
        togglePicker(addBtn);
      };
      bar.appendChild(addBtn);

      const collapseBtn = document.createElement('button');
      collapseBtn.className = 'figcn-pb-ctrl';
      collapseBtn.innerHTML = PB_ICONS.collapse;
      collapseBtn.addEventListener('mouseenter', () => showTooltip(collapseBtn, '收起插件栏'));
      collapseBtn.addEventListener('mouseleave', hideTooltip);
      collapseBtn.onclick = () => {
        hideTooltip();
        closeAllPopovers();
        userState.plugin_sidebar_collapsed = true;
        persistState();
        renderSidebar();
      };
      bar.appendChild(collapseBtn);

      if (!existing) document.body.appendChild(bar);
      updateSidebarPosition();
    }

    // ---- 左侧「工具」面板集成：行内固定图标 + "..." 菜单注入「添加到快捷栏」 ----
    let lastToolsMorePlugin = null;
    let lastToolsMoreAt = 0;

    function findPluginByName(rawName, plugins) {
      const target = (rawName || '').trim().toLowerCase();
      if (!target) return null;
      return (
        plugins.find((p) => p.name.toLowerCase() === target || pluginLabel(p).toLowerCase() === target) ||
        plugins.find((p) => target.startsWith(p.name.toLowerCase()) && p.name.length >= 2) ||
        null
      );
    }

    function extractPluginNameFromMoreButton(btn) {
      const aria = (btn.getAttribute('aria-label') || '').trim();
      const mEn = aria.match(/^More actions for\s+(.+)$/i);
      if (mEn) return mEn[1].trim();
      const mZh = aria.match(/^(.+?)\s*的更多操作$/);
      if (mZh) return mZh[1].trim();
      // 回退：向上查找行容器内的首行文本
      let row = btn.parentElement;
      for (let i = 0; i < 4 && row; i++) {
        const r = row.getBoundingClientRect();
        if (r.width >= 180 && r.height >= 36 && r.height <= 90) {
          const firstLine = (row.innerText || '').split('\n').map((s) => s.trim()).find(Boolean);
          if (firstLine) return firstLine;
          break;
        }
        row = row.parentElement;
      }
      return '';
    }

    function refreshToolsPanelPinButtons() {
      if (!isEditorPage()) return;
      const plugins = collectPlugins();
      if (!plugins.length) return;

      const moreBtns = document.querySelectorAll(
        'button[aria-label^="More actions for "], button[aria-label$="的更多操作"], button[data-tooltip*="更多"], button[aria-label="更多操作"]'
      );
      for (const moreBtn of moreBtns) {
        if (moreBtn.closest('#figcn-plugin-bar, #figcn-ui3-bar')) continue;
        const rect = moreBtn.getBoundingClientRect();
        // 仅处理左侧工具面板内的插件行
        if (rect.width === 0 || rect.height === 0 || rect.left > 460 || rect.top < 80) continue;

        const name = extractPluginNameFromMoreButton(moreBtn);
        const entry = findPluginByName(name, plugins);
        if (!entry || isFigcnBridgePlugin(entry)) continue;

        // 绑定点击监听以便在 "..." 弹出菜单中注入「添加到快捷栏」
        if (!moreBtn.dataset.figcnMoreHooked) {
          moreBtn.dataset.figcnMoreHooked = '1';
          moreBtn.addEventListener('pointerdown', () => {
            lastToolsMorePlugin = entry;
            lastToolsMoreAt = Date.now();
          }, true);
        }

        const parent = moreBtn.parentElement;
        if (!parent) continue;
        let pinBtn = parent.querySelector('.figcn-tools-pin-btn');
        if (!pinBtn) {
          pinBtn = document.createElement('button');
          pinBtn.type = 'button';
          pinBtn.className = 'figcn-tools-pin-btn';
          parent.insertBefore(pinBtn, moreBtn);
        }

        const pinned = isPinned(entry.id);
        pinBtn.classList.toggle('is-pinned', pinned);
        pinBtn.innerHTML = pinned ? PB_ICONS.pinFilled : PB_ICONS.pin;
        pinBtn.title = pinned ? '从右侧快捷栏移除' : '添加到右侧快捷栏';
        pinBtn.dataset.figcnPluginId = entry.id;
        pinBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          togglePin(entry.id, entry.name);
        };
      }
    }

    function tryInjectIntoToolsOverflowMenu() {
      if (!lastToolsMorePlugin || Date.now() - lastToolsMoreAt > 1200) return;
      const menus = document.querySelectorAll('[role="menu"]');
      for (const menu of menus) {
        if (menu.querySelector('.figcn-tools-menu-pin')) continue;
        const rect = menu.getBoundingClientRect();
        if (rect.width === 0 || rect.left > 520) continue;
        const txt = (menu.innerText || '').trim();
        if (!/(从最近项目中移除|Remove from recents|移除|卸载|Uninstall|Save|收藏|保存)/i.test(txt)) {
          continue;
        }
        const entry = lastToolsMorePlugin;
        const pinned = isPinned(entry.id);
        const item = document.createElement('div');
        item.className = 'figcn-tools-menu-pin';
        item.setAttribute('role', 'menuitem');
        item.innerHTML = `${pinned ? PB_ICONS.pinFilled : PB_ICONS.pin}<span>${pinned ? '从快捷栏移除' : '添加到快捷栏'}</span>`;
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        item.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          togglePin(entry.id, entry.name);
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        const existingMenuItem = menu.querySelector('[role="menuitem"]');
        const targetContainer = (existingMenuItem && existingMenuItem.parentElement) || menu;
        targetContainer.appendChild(item);
      }
    }

    // ---- 事件监听与生命周期 ----
    document.addEventListener('mousedown', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      if (
        !target.closest('#figcn-plugin-bar') &&
        !target.closest('#figcn-plugin-picker') &&
        !target.closest('#figcn-plugin-submenu') &&
        !target.closest('#figcn-plugin-ctx') &&
        !target.closest('#figcn-bridge-guide') &&
        !target.closest('#figcn-bridge-panel')
      ) {
        closeAllPopovers();
        if (!bridgeTucked && !target.closest('[data-figcn-bridge-docked="1"]')) {
          bridgeTucked = true;
          syncBridgeWindowTuck();
        }
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAllPopovers();
        if (!bridgeTucked) {
          bridgeTucked = true;
          syncBridgeWindowTuck();
        }
      }
    }, true);

    window.addEventListener('resize', updateSidebarPosition);

    let domScanTimer = null;
    function scheduleToolsScan() {
      if (domScanTimer) return;
      domScanTimer = setTimeout(() => {
        domScanTimer = null;
        syncBridgeWindowTuck();
        updateBridgeStatusDot();
        refreshToolsPanelPinButtons();
        tryInjectIntoToolsOverflowMenu();
      }, 120);
    }

    const toolsObserver = new MutationObserver(scheduleToolsScan);
    toolsObserver.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    });

    function syncSidebarIfHydrated() {
      if (!isEditorPage()) return;
      if (!document.getElementById('figcn-plugin-bar')) {
        renderSidebar();
        return;
      }
      if (userState.plugin_sidebar_collapsed) return;
      const plugins = collectPlugins();
      const bridgeEntry = plugins.find((p) => isFigcnBridgePlugin(p)) || null;
      const byId = new Map(plugins.map((p) => [p.id, p]));
      const pinnedEntries = getPinnedIds()
        .map((id) => byId.get(id))
        .filter((e) => e && !isFigcnBridgePlugin(e));
      const sig = `${bridgeEntry ? 'B1' : 'B0'}|${computePinnedSignature(pinnedEntries)}`;
      if (sig !== lastRenderedSig) {
        renderSidebar(plugins);
      }
    }

    // 初次等待 Figma store 就绪后渲染，并订阅 store 变化以在插件数据异步加载完成后自动刷新
    let storeSubscribed = false;
    let storeRenderTimer = null;
    function attachStoreSubscription() {
      if (storeSubscribed) return;
      const internals = getFigmaInternals();
      if (!internals || !internals.realStore || typeof internals.realStore.subscribe !== 'function') return;
      storeSubscribed = true;
      const scheduleSync = () => {
        if (storeRenderTimer) return;
        storeRenderTimer = setTimeout(() => {
          storeRenderTimer = null;
          syncSidebarIfHydrated();
        }, 250);
      };
      internals.realStore.subscribe(scheduleSync);
      const atomObj = internals.localAtomMod && internals.localAtomProp
        ? internals.localAtomMod[internals.localAtomProp]
        : null;
      if (atomObj && Array.isArray(internals.jotaiStores)) {
        for (const st of internals.jotaiStores) {
          try { st.sub(atomObj, scheduleSync); } catch {}
        }
      }
    }

    // load 后立即挂载，首帧绘制后再读取插件。未就绪时由下方定时同步补齐。
    if (isEditorPage()) {
      renderSidebar([]);
      requestAnimationFrame(() => setTimeout(() => {
        if (!isEditorPage() || !getFigmaInternals()) return;
        attachStoreSubscription();
        syncSidebarIfHydrated();
        refreshToolsPanelPinButtons();
      }, 0));
    }

    let lastPath = location.pathname;
    pollMcpHealth();
    setInterval(pollMcpHealth, 2500);
    setInterval(() => {
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        renderSidebar();
      } else if (isEditorPage()) {
        attachStoreSubscription();
        syncSidebarIfHydrated();
        updateSidebarPosition();
      }
    }, 1000);
  }

  // One outstanding local request per visible editor, regardless of enabled dictionaries.
  function watchDictionaries(revision, fonts, plugins) {
    if (!fonts && !plugins) return;
    let pending = false, dirty = false, wake = false, retry = 5000, timer, controller;
    const canWatch = /^\d+$/.test(revision || '');
    async function run() {
      if (pending || document.hidden) return;
      pending = true;
      wake = false;
      let delay = 30000;
      try {
        if (dirty) {
          dirty = false;
          const results = await Promise.allSettled([fonts?.(), plugins?.()]);
          if (results.some(r => r.status === 'rejected')) throw Error('Retry sync');
        }
        if (!canWatch) {
          dirty = true;
          return;
        }
        if (document.hidden || wake) return;
        controller = new AbortController();
        const timeout = setTimeout(() => controller?.abort(), 26000);
        try {
          const res = await fetch('/__figcn__/updates?v=' + revision, {
            cache: 'no-store', signal: controller.signal
          });
          const next = await res.text();
          if (!res.ok || !/^\d+$/.test(next)) throw Error('Update check unavailable');
          if (revision !== next) {
            revision = next;
            dirty = true;
          }
          retry = 5000;
          delay = 100;
        } finally {
          clearTimeout(timeout);
          controller = null;
        }
      } catch {
        dirty = true;
        delay = retry;
        retry = Math.min(30000, retry * 2);
      } finally {
        pending = false;
        if (!document.hidden) timer = setTimeout(run, wake ? 0 : delay);
      }
    }
    function resume() {
      clearTimeout(timer);
      controller?.abort();
      if (document.hidden) return;
      dirty = true;
      if (pending) wake = true;
      else run();
    }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    dirty = Boolean(plugins);
    run();
  }

  function bootstrap(revision) {
    const plugins = flags.plugin_search ? initPluginCatalog() : null;
    if (flags.font_picker || flags.ui3_toolbar || flags.plugin_sidebar) injectBaseStyles();
    const fonts = flags.font_picker ? initFontPickerEnhancer() : null;
    watchDictionaries(revision, fonts, plugins);
    if (flags.ui3_toolbar) initUi3Toolbar();
    if (flags.plugin_sidebar) {
      // 等首屏资源加载完成，避免在编辑器启动期间探测模块。
      if (document.readyState === 'complete') initPluginSidebar();
      else window.addEventListener('load', initPluginSidebar, { once: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadConfigAndState, { once: true });
  } else {
    loadConfigAndState();
  }
})();
