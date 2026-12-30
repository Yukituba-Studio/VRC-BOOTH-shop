globalThis.LanguageCatalog = (() => {
  const base = 'https://2bakihsmt-ctrl.github.io/KI_VRCBOOTH/lang/';
  const key = 'languageCatalog:v1';
  const japanese = {locale:'ja', code:'JP', name:'日本語'};
  let messages = {}, locale = 'ja';
  function parseIndex(data) {
    if (data?.format !== 1 || data.filePattern !== '{locale}.json' || !Array.isArray(data.languages))
      throw new Error('Invalid language index');
    const seen = new Set();
    const languages = data.languages.filter(entry => {
      if (!entry || !/^[a-z]{2,3}(?:-[A-Z][a-zA-Z]{1,7})?$/.test(entry.locale) ||
          !/^[A-Z]{2,3}$/.test(entry.code) || typeof entry.name !== 'string' ||
          !entry.name.trim() || seen.has(entry.locale)) return false;
      seen.add(entry.locale);
      return true;
    });
    if (!languages.some(entry => entry.locale === 'ja')) languages.unshift(japanese);
    return languages;
  }
  function parseLanguage(data, expected) {
    if (data?.format !== 1 || data.locale !== expected || !data.messages ||
        typeof data.messages !== 'object' || Array.isArray(data.messages)) throw new Error('Invalid language');
    return Object.fromEntries(Object.entries(data.messages).filter(([, value]) => typeof value === 'string'));
  }
  async function download(path, fetcher = fetch) {
    const response = await fetcher(base + path, {cache:'no-cache', signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error('Language download failed');
    return response.json();
  }
  function restore(saved) {
    locale = saved?.locale || 'ja';
    messages = saved?.messages || {};
    globalThis.UIStrings?.use(saved);
  }
  function t(source) { return globalThis.UIStrings ? UIStrings.t(source) : messages[source] || source; }
  return {key, japanese, parseIndex, parseLanguage, download, restore, t,
    get locale() { return locale; }};
})();
