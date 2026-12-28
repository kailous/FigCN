// The proxy supplies a validated JSON object before Figma constructs its formatters.
(function install(config) {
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
