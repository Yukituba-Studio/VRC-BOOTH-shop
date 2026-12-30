(() => {
  const hiddenClass = 'vrbooth-registry-hidden';
  let enabled = false;
  let keys = null;
  let timer;
  let revision = 0;

  function clear() {
    document.querySelectorAll('.' + hiddenClass).forEach(el => el.classList.remove(hiddenClass));
  }
  function resultContainer(heading) {
    // Google changes its markup frequently. Only hide a container with one heading.
    for (const selector of ['.MjjYud', '.g', '.kb0PBd', '.yuRUbf']) {
      const box = heading.closest(selector);
      if (box && box.closest('#search') && box.querySelectorAll('h3').length === 1) return box;
    }
    return null;
  }
  function apply() {
    clear();
    if (!enabled || !keys || location.pathname !== '/search') return;
    document.querySelectorAll('#search h3').forEach(heading => {
      const link = heading.closest('a[href]') || heading.querySelector('a[href]');
      if (!link) return;
      const key = BoothRegistry.shopKey(BoothRegistry.resultUrl(link.href, location.href));
      if (key && !keys.has(key)) {
        const box = resultContainer(heading);
        if (box) box.classList.add(hiddenClass);
      }
    });
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(apply, 180);
  }
  async function refresh() {
    const current = ++revision;
    try {
      const state = await chrome.runtime.sendMessage({type: 'state'});
      if (current !== revision) return;
      enabled = !!(state && state.ok && state.filterEnabled);
      keys = state && state.ok ? new Set(state.shops.map(s => s.key)) : null;
    } catch {
      if (current !== revision) return;
      enabled = false;
      keys = null;
    }
    apply();
  }
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['href']
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('filterEnabled' in changes || 'registryCache' in changes)) refresh();
  });
  window.addEventListener('popstate', schedule);
  setInterval(refresh, 10 * 60 * 1000);
  refresh();
})();
