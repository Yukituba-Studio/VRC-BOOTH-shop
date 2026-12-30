(() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; },
    attr:(el, key, value) => { el.setAttribute(key, value); return value; }
  };
  const old = document.getElementById('enabled');
  const label = document.createElement('label');
  label.className = 'mode-label';
  label.textContent = '表示モード';
  const select = document.createElement('select');
  const options = [];
  for (const [value, text] of [['filter','絞り込み'],['highlight','目立たせる'],['off','OFF']]) {
    const option = document.createElement('option');
    option.value = value; option.textContent = text; select.append(option);
    options.push({option, text});
  }
  globalThis.addEventListener?.('languagechange', () => {
    const t = text => globalThis.LanguageCatalog?.t(text) || text;
    if (label.firstChild) label.firstChild.textContent = t('表示モード');
    for (const {option, text} of options) option.textContent = t(text);
  });
  label.append(select);
  old.closest('label').hidden = true;
  old.closest('label').after(label);
  chrome.storage.local.get(['filterEnabled','highlightMode']).then(saved => {
    select.value = saved.highlightMode ? 'highlight' : saved.filterEnabled === false ? 'off' : 'filter';
  });
  select.addEventListener('change', async () => {
    await chrome.storage.local.set({
      filterEnabled:select.value === 'filter', highlightMode:select.value === 'highlight'
    });
  });
})();
