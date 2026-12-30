(() => {
  const hiddenClass = 'vrbooth-product-hidden';
  let enabled = false;
  let keys = null;
  let revision = 0;
  let timer;

  function cardKey(card) {
    return BoothPage.cardShopKey(card, location.href);
  }
  let listing = BoothPage.isListingPage(location);
  function apply() {
    document.querySelectorAll('.' + hiddenClass).forEach(card => card.classList.remove(hiddenClass));
    const currentListing = BoothPage.isListingPage(location);
    if (currentListing && !listing) refresh();
    listing = currentListing;
    if (!currentListing || !enabled || !keys) return;
    BoothPage.itemCards(document).forEach(card => {
      const key = cardKey(card);
      if (key && !keys.has(key)) card.classList.add(hiddenClass);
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
      keys = state && state.ok ? new Set(state.shops.map(shop => shop.key)) : null;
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
  if (listing) refresh();
})();
