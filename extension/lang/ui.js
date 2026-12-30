// Translate only extension-owned UI strings. Page text and user names remain untouched.
globalThis.UIStrings ||= (() => {
  let locale = 'ja', messages = {};
  const bindings = new Set(), nodes = new WeakMap();
  const key = 'languageCatalog:v1';
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = Object.keys(globalThis.EnglishStrings || {})
    .filter(s => s.includes('{'))
    .sort((a, b) => b.replace(/\{\w+\}/g, '').length - a.replace(/\{\w+\}/g, '').length)
    .map(source => {
      const names = [];
      const re = source.split(/(\{\w+\})/).map(part => {
        if (/^\{\w+\}$/.test(part)) { names.push(part.slice(1, -1)); return '([\\s\\S]*?)'; }
        return escape(part);
      }).join('');
      return {source, names, re:new RegExp('^' + re + '$')};
    });
  const interpolate = (s, values) => s.replace(/\{(\w+)\}/g, (m, k) => values[k] ?? m);
  function t(value) {
    if (typeof value !== 'string' || locale === 'ja') return value;
    if (value.includes(' · ')) return value.split(' · ').map(t).join(' · ');
    const dict = locale === 'en' ? {...messages, ...globalThis.EnglishStrings} :
      locale === 'ko' ? {...messages, ...globalThis.KoreanStrings} : messages;
    if (Object.hasOwn(dict, value)) return dict[value];
    for (const {source, names, re} of patterns) {
      const match = re.exec(value);
      if (match && typeof dict[source] === 'string')
        return interpolate(dict[source], Object.fromEntries(names.map((name, i) => [name, match[i + 1]])));
    }
    return value;
  }
  function write(node, prop, value) {
    const translated = t(value);
    const old = prop === 'textContent' ? node.textContent : node.getAttribute(prop);
    if (old !== translated) {
      if (prop === 'textContent') node.textContent = translated;
      else node.setAttribute(prop, translated);
    }
  }
  function bind(node, prop, value) {
    if (typeof value !== 'string') return value;
    let entries = nodes.get(node);
    if (!entries) { entries = new Map(); nodes.set(node, entries); }
    let entry = entries.get(prop);
    if (!entry) {
      entry = {ref:new WeakRef(node), prop, value};
      entries.set(prop, entry); bindings.add(entry);
    } else entry.value = value;
    write(node, prop, value);
    return value;
  }
  function use(saved) {
    const next = saved?.locale || 'ja', nextMessages = saved?.messages || {};
    if (locale === next && messages === nextMessages) return;
    locale = next; messages = nextMessages;
    for (const entry of bindings) {
      const node = entry.ref.deref();
      if (!node) { bindings.delete(entry); continue; }
      write(node, entry.prop, entry.value);
    }
    globalThis.dispatchEvent?.(new Event('vrc-ui-language-change'));
  }
  if (globalThis.chrome?.storage?.local && globalThis.location?.protocol !== 'chrome-extension:') {
    let revision = 0;
    const resolve = saved => {
      const current = ++revision;
      return globalThis.LanguagePreferences
      ? LanguagePreferences.resolve(saved, globalThis.location?.href, async locale => {
          const response = await chrome.runtime.sendMessage({type:'language:download', locale});
          if (!response?.ok) throw new Error('Download failed');
          return response.messages;
        }).then(value => { if (current === revision) use(value); })
      : use(saved);
    };
    let savedPreference;
    chrome.storage.local.get(key).then(saved => { savedPreference = saved[key]; return resolve(savedPreference); }).catch(() => {});
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === 'local' && key in changes) {
        savedPreference = changes[key].newValue;
        void resolve(savedPreference);
      }
    });
    globalThis.addEventListener?.('popstate', () => void resolve(savedPreference));
    globalThis.navigation?.addEventListener('currententrychange', () => void resolve(savedPreference));
  }
  return {t, use, assign:(node, value) => bind(node, 'textContent', value),
    attr:(node, prop, value) => bind(node, prop, value)};
})();
