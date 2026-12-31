globalThis.BoothPacker = (() => {
  let startGate = Promise.resolve(), lastRequestStart = -Infinity;
  function nextUrl(value, base, searchUrl) {
    if (!value) return null;
    try {
      const url = new URL(value, base), search = new URL(searchUrl);
      if (url.origin !== search.origin || url.pathname !== search.pathname) return null;
      url.hash = '';
      return url.href;
    } catch { return null; }
  }
  function pageNumber(value) {
    try {
      const n = Number(new URL(value).searchParams.get('page') || 1);
      return Number.isSafeInteger(n) && n > 0 ? n : null;
    } catch { return null; }
  }
  function pageUrl(base, number) {
    const url = new URL(base);
    url.searchParams.set('page', String(number));
    return url.href;
  }
  function fresh(savedAt, now = Date.now()) {
    return Number.isFinite(savedAt) && now >= savedAt && now - savedAt < 3600000;
  }
  function sameUrl(a, b) {
    const x = new URL(a), y = new URL(b);
    x.searchParams.sort(); y.searchParams.sort();
    return x.href === y.href;
  }
  // Consume concurrent responses in page order. Never advance past a failed page.
  function conditionKey(value) {
    const url = new URL(value);
    url.hash = '';
    url.searchParams.delete('page');
    url.searchParams.sort();
    return url.href;
  }
  function coolingDown(until, now = Date.now()) {
    return Number.isFinite(until) && until > now;
  }
  // Start at most three requests per batch, with at least 300 ms between starts.
  async function collect({next, searchUrl, loadPage, onPage, isActive, retryDelay, lastPage,
    onLimited = () => {}, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
    const visited = new Set();
    let limited = false, halted = false;
    async function scheduledLoad(url) {
      const permit = startGate.then(async () => {
        if (limited || halted || !isActive()) throw new Error('Stopped');
        let remaining = 300 - (now() - lastRequestStart);
        while (remaining > 0) {
          await wait(remaining);
          if (limited || halted || !isActive()) throw new Error('Stopped');
          remaining = 300 - (now() - lastRequestStart);
        }
        if (limited || !isActive()) throw new Error('Stopped');
        lastRequestStart = now();
      });
      startGate = permit.catch(() => {});
      await permit;
      if (limited || halted || !isActive()) throw new Error('Stopped');
      try { return await loadPage(url); }
      catch (error) {
        if ([403, 429].includes(error.status) && !limited) {
          limited = true;
          await onLimited(error);
        }
        throw error;
      }
    }
    try {
    while (next && isActive()) {
      const first = pageNumber(next);
      if (lastPage && first > lastPage) return {next, reason:'cap'};
      const urls = [next];
      // Only synthesize page numbers when the site's next link uses that parameter.
      if (first && new URL(next).searchParams.has('page')) {
        for (let i = 1; i < 3 && (!lastPage || first + i <= lastPage); i++) urls.push(pageUrl(next, first + i));
      }
      const results = urls.map(async url => {
        try { return {page: await scheduledLoad(url)}; }
        catch (error) { return {error}; }
      });
      for (let i = 0; i < urls.length && isActive(); i++) {
        if (visited.has(urls[i])) return {next: urls[i], reason: 'error'};
        visited.add(urls[i]);
        let result = await results[i];
        if (limited) return {next: urls[i], reason: 'limited'};
        if (result.error) {
          if ([403, 429].includes(result.error.status)) return {next: urls[i], reason: 'limited'};
          for (let attempt = 1; attempt < 3 && result.error && isActive(); attempt++) {
            if (retryDelay) await retryDelay(attempt);
            if (!isActive()) break;
            try { result = {page: await scheduledLoad(urls[i])}; }
            catch (error) { result = {error}; }
            if (limited || [403, 429].includes(result.error?.status)) return {next: urls[i], reason: 'limited'};
          }
          if (!isActive()) return {next: urls[i], reason: 'paused'};
          if (result.error) return {next: urls[i], reason: 'error'};
        }
        if (!isActive()) return {next: urls[i], reason: 'paused'};
        const following = nextUrl(result.page.next, urls[i], searchUrl);
        const keepGoing = await onPage(result.page, urls[i], following);
        if (keepGoing === false && following) {
          halted = true;
          const remaining = await Promise.all(results.slice(i + 1));
          if (limited) return {next: following, reason: 'limited'};
          let cursor = following;
          for (let j = 0; j < remaining.length && cursor && sameUrl(cursor, urls[i + 1 + j]); j++) {
            if (!remaining[j].page) break;
            cursor = nextUrl(remaining[j].page.next, cursor, searchUrl);
            await onPage(remaining[j].page, urls[i + 1 + j], cursor);
          }
          return {next: cursor, reason: cursor ? 'target' : 'end'};
        }
        if (!following) {
          halted = true;
          await Promise.all(results.slice(i + 1));
          return {next: null, reason: limited ? 'limited' : 'end'};
        }
        if (i + 1 >= urls.length || !sameUrl(following, urls[i + 1])) {
          next = following;
          break;
        }
        next = following;
      }
    }
    return {next, reason: next ? 'paused' : 'end'};
    } finally { halted = true; }
  }
  return {nextUrl, pageNumber, pageUrl, fresh, conditionKey, coolingDown, collect};
})();
