(() => {
  let enabled = false, keys = null, names = new Set(), shopNames = new Map(), timer, revision = 0;
  const normalize = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  function clear() {
    document.querySelectorAll('.vrb-highlight, .vrb-card-highlight, .vrb-card-muted').forEach(el =>
      el.classList.remove('vrb-highlight', 'vrb-card-highlight', 'vrb-card-muted'));
    document.querySelectorAll('.vrb-highlight-badge').forEach(el => el.remove());
  }
  function cardStatus(card) {
    const {keys: found, names: labels} = BoothPage.shopCandidates(card, location.href);
    if (found.size === 1) return keys.has(found.values().next().value);
    if (found.size > 1) return null;
    const text = labels.map(normalize).filter(Boolean);
    return text.length ? text.some(name => names.has(name)) : null;
  }
  function apply() {
    clear();
    if (!enabled || !keys) return;
    if (BoothPage.isBoothDomain(location)) {
      if (!BoothPage.isHomePage(location) && !BoothPage.isListingPage(location) &&
          !BoothPage.itemId(location.href)) return;
      BoothPage.itemCards(document, true).forEach(card => {
        const registered = cardStatus(card);
        if (registered !== null) card.classList.add(registered ? 'vrb-card-highlight' : 'vrb-card-muted');
        const key = BoothPage.cardShopKey(card, location.href);
        const existing = card.querySelector?.('.vrb-highlight-shop-name');
        if (registered && key && shopNames.has(key) && !BoothPage.shopCandidates(card, location.href).names.length) {
          if (!existing) {
            if (!document.createElement) return;
            const label = document.createElement('span');
            label.className = 'vrb-highlight-shop-name';
            label.textContent = shopNames.get(key);
            BoothPage.cardFooter(card).append(label);
          } else if (existing.textContent !== shopNames.get(key)) existing.textContent = shopNames.get(key);
        } else existing?.remove();
      });
    } else if (location.pathname === '/search') {
      document.querySelectorAll('#search h3').forEach(h => {
        const link = h.closest('a[href]') || h.querySelector('a[href]');
        const key = link && BoothRegistry.shopKey(BoothRegistry.resultUrl(link.href, location.href));
        if (!keys.has(key)) return;
        for (const selector of ['.MjjYud','.g','.kb0PBd','.yuRUbf']) {
          const box = h.closest(selector);
          if (box && box.closest('#search') && box.querySelectorAll('h3').length === 1) {
            box.classList.add('vrb-highlight'); break;
          }
        }
      });
    }
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(apply, 180); }
  async function refresh() {
    const token = ++revision;
    let saved;
    try { saved = await chrome.storage.local.get(['highlightMode', 'registryCache']); } catch { saved = {}; }
    if (token !== revision) return;
    enabled = !!saved.highlightMode;
    const shops = saved.registryCache?.shops;
    keys = Array.isArray(shops) ? new Set(shops.map(s => s.key || BoothRegistry.shopKey(s.shopUrl)).filter(Boolean)) : null;
    names = new Set(Array.isArray(shops) ? shops.flatMap(s =>
      [normalize(s.shopName), normalize(s.key || BoothRegistry.shopKey(s.shopUrl))]).filter(Boolean) : []);
    shopNames = new Map(Array.isArray(shops) ? shops.map(s =>
      [s.key || BoothRegistry.shopKey(s.shopUrl), s.shopName || s.key]) : []);
    apply();
  }
  new MutationObserver(schedule).observe(document.documentElement, {
    childList:true, subtree:true, attributes:true, attributeFilter:['href']
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('highlightMode' in changes || 'registryCache' in changes)) refresh();
  });
  window.addEventListener('popstate', schedule);
  refresh();
})();
