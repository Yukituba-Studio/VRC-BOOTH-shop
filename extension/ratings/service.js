globalThis.StarService = (() => {
  const listUrl = 'https://2bakihsmt-ctrl.github.io/KI_VRCBOOTH/items.json';
  const rateUrl = 'https://booth-shop-registry.kirikabu.workers.dev/rate';
  const ratingIdentityUserIdKey = 'ratingIdentityUserId';
  const userIdPattern = /^usr_[a-z0-9_-]{1,64}$/i;
  const registrationSecretPattern = /^VRCB_[A-Za-z0-9_-]{43}$/;
  const selectedCache = new Map();
  let selectedAt = 0, selectedVersion = 2;
  const pending = new Set();
  async function ratingIdentity() {
    const selected = (await chrome.storage.local.get(ratingIdentityUserIdKey))[ratingIdentityUserIdKey];
    if (typeof selected !== 'string' || !userIdPattern.test(selected)) return null;
    const key = 'registrationSecret:' + selected;
    const secret = (await chrome.storage.local.get(key))[key];
    if (typeof secret !== 'string' || !registrationSecretPattern.test(secret)) return null;
    return {userId:selected, secret};
  }
  async function handle(message) {
    if (message.type === 'stars:load') {
      if (Array.isArray(message.ids)) {
        const ids = [...new Set(message.ids.filter(id => typeof id === 'string' && /^\d{1,20}$/.test(id)))].slice(0, 100);
        if (!ids.length) return {ok:true, data:{version:2,items:{}}};
        try {
          if (message.fresh || Date.now() - selectedAt >= 300000) {
            selectedCache.clear();
            selectedAt = Date.now();
          }
          const missing = ids.filter(id => !selectedCache.has(id));
          if (missing.length) {
            const response = await fetch(listUrl, {cache:message.fresh ? 'no-store' : 'default',
              signal:AbortSignal.timeout(15000)});
            if (!response.ok && response.status !== 404) throw new Error('HTTP ' + response.status);
            const data = response.status === 404 ? {version:2,items:{}} : await StarSelection.read(response, missing);
            if (data.version !== selectedVersion) { selectedCache.clear(); selectedVersion = data.version; }
            const entries = data.version === 2 ? data.items :
              Object.fromEntries(data.items.map(item => [String(item.itemId), item]));
            for (const id of missing) selectedCache.set(id, entries[id] || null);
          }
          const entries = ids.filter(id => selectedCache.get(id)).map(id => [id, selectedCache.get(id)]);
          let rising = [];
          if (globalThis.StarTrends) {
            const data = selectedVersion === 1 ? {version:1, items:entries.map(([, item]) => item)} :
              {version:2, items:Object.fromEntries(entries)};
            const groups = StarModel.index(data);
            const counts = ids.map(id => [id, StarModel.total(groups, id)?.count || 0]);
            try { rising = await StarTrends.observe(counts); } catch {}
          }
          return {ok:true, rising, data:selectedVersion === 1
            ? {version:1, items:entries.map(([, item]) => item)}
            : {version:2, items:Object.fromEntries(entries)}};
        } catch { return {ok:false}; }
      }
      return {ok:false};
    }
    const deleting = message.type === 'stars:delete';
    if (!deleting && message.type !== 'stars:submit') return {ok:false};
    const id = StarModel.itemId(message.item), kind = message.kind;
    const variation = kind === 'purchase' ? message.variation : null;
    if (!id || !['purchase','gift'].includes(kind) ||
        (kind === 'purchase' && !StarModel.validVariation(variation)) ||
        (!deleting && (!Number.isInteger(message.stars) || message.stars < 1 || message.stars > 5)))
      return {ok:false};
    let identity;
    try { identity = await ratingIdentity(); }
    catch { return {ok:false}; }
    if (!identity) return {ok:false, needsVerification:true};
    if (message.identityUserId !== identity.userId) return {ok:false};
    const key = StarModel.storageKey(id, kind, variation, identity.userId);
    if (pending.has(key)) return {ok:false};
    pending.add(key);
    try {
      const payload = {
        item:message.item,
        kind,
        userId:identity.userId,
        secret:identity.secret,
      };
      if (deleting) payload.action = 'delete';
      else payload.stars = message.stars;
      if (kind === 'purchase') payload.variation = variation;
      const response = await fetch(rateUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        cache:'no-store',
        signal:AbortSignal.timeout(15000)
      });
      const body = (await response.text()).trim();
      const result = /^OK(?:\s+([0-5]))?$/i.exec(body);
      if (!response.ok && response.status === 403 && body === 'ERROR: invalid registration passphrase')
        return {ok:false, needsVerification:true};
      if (!response.ok || !result) return {ok:false};
      const prev = result[1] === undefined ? 0 : Number(result[1]);
      if (deleting) await chrome.storage.local.remove(key);
      else await chrome.storage.local.set({[key]:message.stars});
      selectedCache.clear();
      return {ok:true, prev, unchanged:!deleting && prev === message.stars};
    } catch { return {ok:false}; }
    finally { pending.delete(key); }
  }
  return {handle};
})();
