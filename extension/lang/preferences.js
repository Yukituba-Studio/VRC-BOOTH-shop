globalThis.LanguagePreferences ||= (() => {
  const key = 'languageCatalog:v1';
  function boothLanguage(url) {
    try {
      const u = new URL(url);
      if (u.hostname !== 'booth.pm' && !u.hostname.endsWith('.booth.pm')) return null;
      const segment = u.pathname.split('/')[1];
      return /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(segment) ? segment.toLowerCase() : 'ja';
    } catch { return null; }
  }
  function manual(saved) {
    // Older versions saved a locale only after the user selected it.
    return saved?.manualLocale || (!saved?.automatic && saved?.locale) || '';
  }
  function effective(saved, url) {
    return manual(saved) || (boothLanguage(url) && boothLanguage(url) !== 'ja' ? 'en' : 'ja');
  }
  async function resolve(saved, url, download) {
    const locale = effective(saved, url);
    if (locale === 'ja') return {locale, messages:{}};
    let messages = saved?.files?.[locale] || (saved?.locale === locale ? saved.messages : null);
    if (!messages || !Object.hasOwn(messages, 'このショップを登録')) {
      try { messages = await download(locale); } catch {
        if (!messages) return {locale:'ja', messages:{}};
      }
    }
    return {locale, messages:messages || {}};
  }
  return {key, boothLanguage, manual, effective, resolve};
})();
