// The proxy supplies a validated JSON object before Figma constructs its formatters.
(function install(config, session) {
  // Only match fixed UI labels in the editor. Never send text, URLs or credentials.
  if (session && window.top === window && /^\/(design|file|board|slides)\//.test(location.pathname)) {
    const labels = [
      ['分享', 'Share'], ['设计', 'Design'], ['原型', 'Prototype'], ['图层', 'Layers'],
      ['资产', 'Assets'], ['主菜单', 'Main menu'], ['演示', 'Present'], ['移动工具', 'Move'],
      ['评论', 'Comment'], ['形状工具', 'Shape tools'], ['资源', 'Resources']
    ];
    const send = async language => {
      const url = '/__figcn__/ui';
      const options = {credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
        mode: 'same-origin', redirect: 'error'};
      const check = await fetch(url, {...options, method: 'HEAD'});
      if (check.headers.get('X-FigCN-Session') !== session) return;
      await fetch(url, {...options, method: 'POST',
        headers: {'X-FigCN-Session': session, 'X-FigCN-UI': language}});
    };
    let attempts = 0;
    const inspect = () => {
      if (document.hidden) {
        document.addEventListener('visibilitychange', inspect, {once: true});
        return;
      }
      const hits = [new Set(), new Set()];
      for (const el of document.querySelectorAll('button,[role="button"],[role="tab"]')) {
        if (el.closest('[contenteditable],[aria-hidden="true"],[hidden],[role="dialog"],[data-figcn]')) continue;
        const text = el.getAttribute('aria-label') || el.getAttribute('data-tooltip') ||
          (el.childElementCount <= 2 && el.textContent.trim());
        const index = labels.findIndex(pair => pair.includes(text));
        if (index < 0 || !el.getClientRects().length) continue;
        hits[labels[index].indexOf(text)].add(index);
      }
      if (hits[0].size >= 2) return void send('zh').catch(() => {});
      if (++attempts < 20) setTimeout(inspect, 1500);
      else void send(hits[1].size >= 2 ? 'en' : 'unknown').catch(() => {});
    };
    setTimeout(inspect, 1000);
  }

  const rule = config?.rules?.relative_time;
  const Native = globalThis.Intl?.RelativeTimeFormat;
  if (!rule?.enabled || !Native || globalThis.__FIGCN_RELATIVE_TIME__) return;
  const target = config.dictionary.relative_time_locales.en;
  if (!Native.supportedLocalesOf(target).length) return;
  Intl.RelativeTimeFormat = new Proxy(Native, {
    construct(original, args, ctor) {
      const formatter = Reflect.construct(original, args, ctor);
      const {locale, style} = formatter.resolvedOptions();
      if (!/^en(?:-|$)/i.test(locale) || !rule.styles.includes(style)) return formatter;
      return Reflect.construct(original, [target, args[1]], ctor);
    }
  });
  globalThis.__FIGCN_RELATIVE_TIME__ = true;
})
