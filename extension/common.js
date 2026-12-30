/* Shared by the service worker, popup and content scripts. */
globalThis.BoothRegistry ||= (() => {
  function shopKey(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
      const match = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.booth\.pm$/i.exec(url.hostname);
      return match && !['www','accounts','help'].includes(match[1].toLowerCase()) ? match[1].toLowerCase() : null;
    } catch { return null; }
  }
  function itemId(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' ||
          !(url.hostname === 'booth.pm' || shopKey(url.href))) return null;
      return /^\/(?:(?:[a-z]{2}(?:-[a-z]{2})?)\/)?items\/(\d+)\/?$/i.exec(url.pathname)?.[1] || null;
    } catch { return null; }
  }
  function shopUrl(key) { return 'https://' + key + '.booth.pm/'; }
  function displayName(shop, metadataTitle = '') {
    const key = String(shop?.key || '').trim();
    for (const value of [shop?.shopName, metadataTitle]) {
      const name = typeof value === 'string' ? value.trim() : '';
      if (name && name.toLowerCase() !== key.toLowerCase()) return name;
    }
    return key;
  }
  function userCount(shops) {
    const ids = new Set();
    for (const shop of shops || []) for (const person of shop.registeredBy || []) {
      if (typeof person?.id === 'string' && person.id.trim()) ids.add(person.id.trim());
    }
    return ids.size;
  }
  function normalize(data) {
    if (!data || data.version !== 1 || !Array.isArray(data.shops)) throw new Error('Invalid registry');
    const seen = new Set();
    return data.shops.flatMap(item => {
      if (!item || typeof item.shopUrl !== 'string') return [];
      const key = shopKey(item.shopUrl);
      if (!key || seen.has(key)) return [];
      seen.add(key);
      const registeredBy = Array.isArray(item.registeredBy) ? item.registeredBy
        .filter(x => x && ((typeof x.name === 'string' && x.name.trim()) ||
          (x.anonymous === true && typeof x.id === 'string' && x.id.trim())))
        .map(x => ({name: typeof x.name === 'string' ? x.name : '', at: x.at || '',
          ...(typeof x.id === 'string' && x.id.trim() ? {id: x.id.trim()} : {}),
          ...(x.anonymous === true ? {anonymous: true} : {})})) : [];
      return [{key, shopUrl: shopUrl(key), shopName: typeof item.shopName === 'string' && item.shopName.trim() ? item.shopName : key, thumbnailUrl: typeof item.thumbnailUrl === 'string' ? item.thumbnailUrl : '', firstRegisteredAt: item.firstRegisteredAt || '', lastRegisteredAt: item.lastRegisteredAt || '', registeredBy}];
    });
  }
  function resultUrl(href, base) {
    try {
      const u = new URL(href, base);
      if (['www.google.com', 'www.google.co.jp', 'google.com', 'google.co.jp'].includes(u.hostname) && u.pathname === '/url') {
        return u.searchParams.get('q') || u.searchParams.get('url') || u.href;
      }
      return u.href;
    } catch { return ''; }
  }
  function vrSearch(name) { return 'https://vrchat.com/home/search/' + encodeURIComponent(name); }
  function vrLink(person) {
    return typeof person.id === 'string' && person.id.trim()
      ? 'https://vrchat.com/home/user/' + encodeURIComponent(person.id.trim())
      : vrSearch(person.name);
  }
  return {shopKey, itemId, shopUrl, displayName, normalize, userCount, resultUrl, vrSearch, vrLink};
})();
