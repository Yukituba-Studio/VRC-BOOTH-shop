(() => {
  const catalog = LanguageCatalog;
  const button = document.getElementById('language-toggle');
  const list = document.getElementById('language-list');
  let languages = [catalog.japanese], saved = {}, open = false, busy = false;
  function translate() {
    catalog.restore(saved);
    document.documentElement.lang = catalog.locale;
    for (const el of document.querySelectorAll('[data-i18n]'))
      el.textContent = catalog.t(el.dataset.i18n);
    for (const el of document.querySelectorAll('[data-i18n-aria]'))
      el.setAttribute('aria-label', catalog.t(el.dataset.i18nAria));
    button.textContent = (languages.find(x => x.locale === catalog.locale)?.code || 'JP') + ' 🌐';
    button.setAttribute('aria-label', catalog.t('言語'));
    globalThis.dispatchEvent(new Event('languagechange'));
  }
  function render() {
    list.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    list.replaceChildren();
    if (!open) return;
    for (const entry of languages) {
      const option = document.createElement('button');
      option.type = 'button';
      const installed = entry.locale === 'ja' || !!saved.files?.[entry.locale];
      option.className = installed ? 'language-installed' : 'language-download';
      option.textContent = entry.name + ' ' + entry.code;
      if (!installed) {
        const icon = document.createElement('img');
        icon.src = 'lang/download.png';
        icon.alt = '';
        option.append(icon);
      }
      option.disabled = busy;
      option.addEventListener('click', () => void select(entry));
      list.append(option);
    }
  }
  async function select(entry) {
    if (busy) return;
    busy = true; render();
    try {
      const files = {...saved.files};
      if (entry.locale !== 'ja' && (!files[entry.locale] || !Object.hasOwn(files[entry.locale], 'このショップを登録')))
        files[entry.locale] = catalog.parseLanguage(await catalog.download(entry.locale + '.json'), entry.locale);
      saved = {...saved, files, manualLocale:entry.locale, automatic:false,
        locale:entry.locale, messages:files[entry.locale] || {}};
    } catch {
      saved = {...saved, manualLocale:'ja', automatic:false, locale:'ja', messages:{}};
    }
    try { await chrome.storage.local.set({[catalog.key]:saved}); } catch {}
    busy = false; open = false; translate(); render();
  }
  button.addEventListener('click', () => { open = !open; render(); });
  void (async () => {
    try { saved = (await chrome.storage.local.get(catalog.key))[catalog.key] || {}; } catch {}
    try { if (saved.index) languages = catalog.parseIndex(saved.index); } catch {}
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true}).catch(() => []);
    const effective = await LanguagePreferences.resolve(saved, tab?.url, async locale => {
      const data = await catalog.download(locale + '.json');
      const messages = catalog.parseLanguage(data, locale);
      saved = {...saved, automatic:!LanguagePreferences.manual(saved),
        files:{...saved.files, [locale]:messages}};
      await chrome.storage.local.set({[catalog.key]:saved});
      return messages;
    });
    // Keep automatic selection separate from the user's explicit preference.
    const stored = saved;
    saved = {...saved, ...effective};
    translate(); render();
    saved = stored;
    try {
      const index = await catalog.download('index.json');
      languages = catalog.parseIndex(index);
      saved = {...saved, index};
      await chrome.storage.local.set({[catalog.key]:saved});
      button.textContent = (languages.find(x => x.locale === catalog.locale)?.code || 'JP') + ' 🌐';
      render();
    } catch {}
  })();
})();
