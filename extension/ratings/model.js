globalThis.StarModel = (() => {
  // booth.pm の商品URLにはショップ名がないため、特定できたショップのURLにする
  function ratingUrl(id, shop, href) {
    if (shop) return BoothRegistry.shopUrl(shop) + 'items/' + id;
    const url = new URL(href);
    return url.origin + url.pathname;
  }
  function validStars(value) {
    return Number.isInteger(value) && value >= 1 && value <= 5;
  }
  function itemId(value) {
    return BoothPage.itemId(value);
  }
  function validVariation(value) {
    return typeof value === 'string' && /^\d{1,20}$/.test(value);
  }
  function aggregate(group) {
    const sum = Array.isArray(group) ? group[0] : group?.sum;
    const count = Array.isArray(group) ? group[1] : group?.count;
    if (!Number.isSafeInteger(count) || count <= 0 ||
        !Number.isSafeInteger(sum) || sum < count || sum > count * 5) return null;
    return {sum, count};
  }
  function index(data) {
    const result = new Map();
    if (data?.version === 2 && data.items && typeof data.items === 'object' &&
        !Array.isArray(data.items)) {
      for (const [id, item] of Object.entries(data.items)) {
        if (!/^\d+$/.test(id) || !item || typeof item !== 'object') continue;
        const purchase = aggregate(item.p);
        const gift = aggregate(item.g);
        if (purchase) result.set(id + ':purchase', purchase);
        if (gift) result.set(id + ':gift', gift);
        if (!item.v || typeof item.v !== 'object' || Array.isArray(item.v)) continue;
        for (const [variation, pair] of Object.entries(item.v)) {
          const group = aggregate(pair);
          if (validVariation(variation) && group)
            result.set(id + ':' + variation + ':purchase', group);
        }
      }
      return result;
    }
    if (data?.version !== 1 || !Array.isArray(data.items)) return result;
    for (const item of data.items) {
      if (!item || !/^\d+$/.test(String(item.itemId))) continue;
      const id = String(item.itemId);
      for (const kind of ['purchase', 'gift']) {
        const group = aggregate(item[kind]);
        if (group) result.set(id + ':' + kind, group);
      }
      const variations = item.variations;
      const entries = Array.isArray(variations)
        ? variations.map(value => [String(value?.variationId ?? ''), value])
        : variations && typeof variations === 'object' ? Object.entries(variations) : [];
      for (const [variation, value] of entries) {
        const group = aggregate(value?.purchase);
        if (validVariation(variation) && group) result.set(id + ':' + variation + ':purchase', group);
      }
    }
    return result;
  }
  function scope(id, kind, variation) {
    return kind === 'purchase' ? id + ':' + variation + ':purchase' : id + ':gift';
  }
  function storageKey(id, kind, variation, userId = '') {
    return 'stars:v4:' + (userId || 'unverified') + ':' + scope(id, kind, variation);
  }
  function format(group) {
    const a = aggregate(group);
    return a ? (a.sum / a.count).toFixed(1) + ' ' + a.count + '名' : '';
  }
  function total(groups, id) {
    const purchase = aggregate(groups.get(id + ':purchase'));
    const gift = aggregate(groups.get(id + ':gift'));
    if (!purchase && !gift) return null;
    return aggregate({sum:(purchase?.sum || 0) + (gift?.sum || 0),
      count:(purchase?.count || 0) + (gift?.count || 0)});
  }
  function giftLabel(groups, id) {
    const gift = aggregate(groups.get(id + ':gift'));
    const purchase = aggregate(groups.get(id + ':purchase'));
    if (!gift) return null;
    if (!purchase) return 'ギフト評価のみ';
    return gift.count >= 10 && gift.count > 3 * purchase.count ? 'ギフト評価多め' : null;
  }
  function adjust(group, stars, prev) {
    if (!Number.isInteger(stars) || stars < 1 || stars > 5 ||
        !Number.isInteger(prev) || prev < 0 || prev > 5) return null;
    const base = aggregate(group);
    if (!base && prev) return null;
    return aggregate({sum:(base?.sum || 0) + stars - prev, count:(base?.count || 0) + (prev ? 0 : 1)});
  }
  function remove(group, stars) {
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) return null;
    const base = aggregate(group);
    if (!base || base.sum < stars) return null;
    if (base.count === 1) return null;
    return aggregate({sum:base.sum - stars, count:base.count - 1});
  }
  function purchaseDisplay(groups, id, variation) {
    const specific = aggregate(groups.get(scope(id, 'purchase', variation)));
    return specific ? {group:specific} : null;
  }
  return {itemId, ratingUrl, validStars, validVariation, aggregate, index, scope, storageKey, format, total, giftLabel, adjust, remove, purchaseDisplay};
})();
