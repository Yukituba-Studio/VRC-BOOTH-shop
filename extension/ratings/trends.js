// Trends reflect counts observed on this browser, using the existing public data.
globalThis.StarTrends = (() => {
  const hour = 3600000, windowMs = 24 * hour;
  const key = 'ratingTrends:v1';
  let queue = Promise.resolve();
  function sample(previous, count, now) {
    const samples = (Array.isArray(previous) ? previous : [])
      .filter(s => Number.isSafeInteger(s?.count) && s.count >= 0 &&
        Number.isFinite(s.at) && s.at <= now && now - s.at <= windowMs);
    const baseline = samples[0]?.count;
    const rising = baseline !== undefined && count - baseline >= 10 &&
      count >= 2 * Math.max(1, baseline);
    if (!samples.length || now - samples[samples.length - 1].at >= hour)
      samples.push({at:now, count});
    return {samples:samples.slice(-25), rising};
  }
  function observe(counts, storage = chrome.storage.local, now = Date.now()) {
    const work = queue.catch(() => {}).then(async () => {
      const saved = (await storage.get(key))[key] || {};
      const rising = [];
      let changed = false;
      for (const [id, count] of counts) {
        if (!/^\d{1,20}$/.test(id) || !Number.isSafeInteger(count) || count < 0) continue;
        const result = sample(saved[id], count, now);
        if (JSON.stringify(saved[id]) !== JSON.stringify(result.samples)) changed = true;
        saved[id] = result.samples;
        if (result.rising) rising.push(id);
      }
      const retained = Object.entries(saved).filter(([, rows]) =>
        Array.isArray(rows) && rows.length && now - rows[rows.length - 1].at <= windowMs)
        .sort((a,b) => b[1][b[1].length - 1].at - a[1][a[1].length - 1].at).slice(0, 2000);
      if (retained.length !== Object.keys(saved).length) changed = true;
      if (changed) await storage.set({[key]:Object.fromEntries(retained)});
      return rising;
    });
    queue = work;
    return work;
  }
  return {sample, observe};
})();
