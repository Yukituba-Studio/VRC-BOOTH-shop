(() => {
  const toggle = document.getElementById('notice-toggle');
  const dot = document.getElementById('notice-dot');
  const list = document.getElementById('notice-list');
  let open = false, state = {}, update = null, updateSeen = '';
  function markUpdateRead() {
    if (!update || updateSeen === update.version) return;
    updateSeen = update.version;
    void chrome.storage.local.set({updateNoticeSeen:updateSeen}).catch(() => {});
  }
  function render() {
    const notices = NoticeCenter.active(state);
    dot.hidden = open || (!notices.some(n => n.unread) && (!update || updateSeen === update.version));
    list.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    list.replaceChildren();
    if (open && !notices.length && !update) {
      const empty = document.createElement('p');
      empty.textContent = globalThis.LanguageCatalog?.t('お知らせはありません。') || 'お知らせはありません。';
      list.append(empty);
    }
    if (open) for (const n of notices) {
      const card = document.createElement('div');
      card.className = 'notice-card notice-' + n.color;
      card.textContent = globalThis.LanguageCatalog?.t(n.text) || n.text;
      list.append(card);
    }
    if (open && update) {
      const link = document.createElement('a');
      link.className = 'notice-card notice-blue notice-update';
      link.textContent = globalThis.LanguageCatalog?.t('アップデートがあります') || 'アップデートがあります';
      link.href = update.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      list.append(link);
      markUpdateRead();
    }
  }
  toggle.addEventListener('click', () => {
    open = !open;
    render();
    if (open) void chrome.runtime.sendMessage({type:'notice:read'}).catch(() => {});
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && NoticeCenter.key in changes) {
      state = changes[NoticeCenter.key].newValue || {};
      render();
      if (open && NoticeCenter.active(state).some(n => n.unread))
        void chrome.runtime.sendMessage({type:'notice:read'}).catch(() => {});
    }
  });
  chrome.storage.local.get(NoticeCenter.key).then(saved => {
    state = saved[NoticeCenter.key] || {};
    render();
  }).catch(() => {});
  if (globalThis.UpdateNotice && globalThis.UpdateNoticeConfig && chrome.runtime.getManifest) {
    void (async () => {
      try {
        const saved = await chrome.storage.local.get('updateNoticeSeen');
        updateSeen = saved.updateNoticeSeen || '';
        update = await UpdateNotice.check(UpdateNoticeConfig, chrome.runtime.getManifest().version);
        render();
      } catch {}
    })();
  }
  setInterval(render, 15000);
  globalThis.addEventListener?.('languagechange', render);
})();
