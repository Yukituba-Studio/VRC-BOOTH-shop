/* Collection is owned by the service worker. Checkpoints survive worker restarts. */
globalThis.BoothPackWorker = (() => {
  const runs = new Map(), locks = new Map();
  const jobPrefix = 'boothPackJob:v1:', alarm = 'boothPackResume';
  const cacheKey = search => 'boothPack:v3:' + search;
  const cooldownKey = search => 'boothPackCooldown:v1:' + search;
  const jobKey = search => jobPrefix + search;
  const stageKey = search => 'boothPackStage:v1:' + search;
  const get = async key => (await chrome.storage.local.get(key))[key];
  const put = (key, value) => chrome.storage.local.set({[key]: value});
  const remove = key => chrome.storage.local.remove(key);
  async function ensureAlarm() {
    if (!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm, {periodInMinutes: 1});
  }
  function validSearch(value) {
    try {
      const u = new URL(value);
      if (u.origin !== 'https://booth.pm' || !BoothPage.isSearchUrl(u.href)) return null;
      return BoothPacker.conditionKey(u.href);
    } catch { return null; }
  }
  function locked(search, fn) {
    const prior = locks.get(search) || Promise.resolve();
    const work = prior.catch(() => {}).then(fn);
    locks.set(search, work);
    work.finally(() => { if (locks.get(search) === work) locks.delete(search); }).catch(() => {});
    return work;
  }
  async function parserReady() {
    const url = chrome.runtime.getURL('pack-offscreen.html');
    const contexts = chrome.runtime.getContexts ?
      await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url]}) :
      (await clients.matchAll()).filter(client => client.url === url);
    if (contexts.length) return;
    if (!parserReady.creating) {
      parserReady.creating = chrome.offscreen.createDocument({
        url: 'pack-offscreen.html', reasons: ['DOM_PARSER'],
        justification: 'BOOTH検索結果の商品カードを解析して保存します'
      }).finally(() => { parserReady.creating = null; });
    }
    await parserReady.creating;
  }
  async function parsePage(base, search, keys, signal) {
    const response = await fetch(base, {signal, credentials: 'include'});
    if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), {status: response.status});
    const html = await response.text();
    await parserReady();
    const result = await chrome.runtime.sendMessage({target: 'pack-parser', html, base, search, keys});
    if (!result?.ok) {
      await globalThis.NoticeCenter?.report('read').catch(() => {});
      throw new Error('商品一覧を取得できませんでした');
    }
    await globalThis.NoticeCenter?.clear('read').catch(() => {});
    return result.page;
  }
  function delay(ms, signal) {
    return new Promise(resolve => {
      if (signal.aborted) { resolve(); return; }
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, {once: true});
    });
  }
  function promote(snapshot, target) {
    const count = Math.min(target - snapshot.entries.length, snapshot.pending.length);
    if (count > 0) snapshot.entries.push(...snapshot.pending.splice(0, count));
  }
  function ingest(snapshot, page, target) {
    const seen = new Set([...snapshot.entries, ...snapshot.pending].map(x => x.id));
    for (const card of page.cards) {
      if (!seen.has(card.id)) { seen.add(card.id); snapshot.pending.push(card); }
    }
    snapshot.checked++;
    snapshot.next = page.next;
    snapshot.complete = !page.next;
    snapshot.savedAt = Date.now();
    promote(snapshot, target);
  }
  async function run(search, job, controller) {
    const signal = controller.signal;
    const live = () => !signal.aborted;
    const enabled = (await chrome.storage.local.get('filterEnabled')).filterEnabled !== false;
    if (!enabled) { await remove(jobKey(search)); return; }
    if (BoothPacker.coolingDown(await get(cooldownKey(search)))) return;
    const shops = await registry();
    const keys = shops.map(s => s.key), signature = JSON.stringify([...keys].sort());
    const cached = await get(cacheKey(search));
    const valid = cached?.version === 3 && cached.signature === signature &&
      Array.isArray(cached.entries) && Array.isArray(cached.pending);
    const fresh = valid && BoothPacker.fresh(cached.savedAt);
    const staged = !fresh && !job.reset ? await get(stageKey(search)) : null;
    // Keep the previous snapshot visible while rebuilding an expired cache.
    let snapshot = fresh && !job.reset ? cached :
      staged?.signature === signature && Array.isArray(staged.entries) && Array.isArray(staged.pending) ? staged : {
      version: 3, signature, savedAt: Date.now(), checked: 0,
      next: search, complete: false, entries: [], pending: []
    };
    job.reset = false;
    let published = fresh || !valid;
    async function publish() {
      if (!live()) return;
      await put(cacheKey(search), snapshot);
      await remove(stageKey(search));
    }
    while (live()) {
      promote(snapshot, job.target);
      if (snapshot.complete || snapshot.entries.length >= job.target || !snapshot.next) {
        if (published || snapshot.complete || snapshot.entries.length >= job.pageEnd) {
          published = true;
          await publish();
        }
        return {covered: snapshot.entries.length, complete: snapshot.complete};
      }
      const result = await BoothPacker.collect({
        next: snapshot.next, searchUrl: search, isActive: live,
        loadPage: base => parsePage(base, search, keys, signal),
        wait: ms => delay(ms, signal), retryDelay: n => delay(n * 1000, signal),
        onLimited: async () => {
          controller.abort();
          const until = Date.now() + 30 * 60 * 1000;
          await put(cooldownKey(search), until);
          await globalThis.NoticeCenter?.report('limit', until).catch(() => {});
          if (published) await put(cacheKey(search), snapshot);
          else await put(stageKey(search), snapshot);
        },
        onPage: async page => {
          if (!live()) return false;
          ingest(snapshot, page, job.target);
          if (!published && (snapshot.complete || snapshot.entries.length >= job.pageEnd)) published = true;
          if (published) await publish();
          else await put(stageKey(search), snapshot);
          return !snapshot.complete && snapshot.entries.length < job.target;
        }
      });
      if (!live()) return;
      if (result.reason === 'error') throw new Error('読み込み失敗が続いたため停止しました');
      if (result.reason === 'limited') return;
      if (snapshot.complete) {
        if (!published) { published = true; await publish(); }
        return {covered: snapshot.entries.length, complete: true};
      }
    }
  }
  function launch(search, job) {
    if (runs.has(search)) return;
    const controller = new AbortController(), entry = {controller, job};
    runs.set(search, entry);
    entry.promise = (async () => {
      try {
        while (!controller.signal.aborted) {
          const result = await run(search, job, controller);
          if (!result || controller.signal.aborted || BoothPacker.coolingDown(await get(cooldownKey(search)))) break;
          if (!result.complete && result.covered < job.target) continue;
          await remove(jobKey(search));
          if (!result.complete && result.covered < job.target) {
            await put(jobKey(search), {target: job.target, pageEnd: job.pageEnd, reset: false});
            continue;
          }
          break;
        }
      } catch (error) {
        await put('boothPackError:v1:' + search, String(error.message || error));
        await remove(jobKey(search));
      } finally {
        if (runs.get(search) === entry) runs.delete(search);
      }
    })();
  }
  async function request(message, sender) {
    const search = validSearch(sender.url || sender.tab?.url);
    if (!search) return {ok: false};
    const page = BoothPacker.pageNumber(sender.url || sender.tab.url);
    if (!page || !Number.isSafeInteger((page + 1) * 15)) return {ok: false};
    return locked(search, async () => {
      const {filterEnabled} = await chrome.storage.local.get('filterEnabled');
      if (filterEnabled === false) return {ok: false};
      const until = await get(cooldownKey(search));
      if (BoothPacker.coolingDown(until)) {
        const prior = await get(jobKey(search)) || {};
        await put(jobKey(search), {target: Math.max(prior.target || 0, (page + 1) * 15),
          pageEnd: Math.max(prior.pageEnd || 0, page * 15), reset: false});
        await ensureAlarm();
        return {ok: true, cooldown: until};
      }
      const running = runs.get(search);
      if (running && (message.reset || running.controller.signal.aborted)) {
        running.controller.abort();
        await running.promise;
      }
      if (message.reset) {
        await remove(cacheKey(search));
        await remove(stageKey(search));
        await remove('boothPackError:v1:' + search);
      }
      const current = !message.reset && runs.get(search);
      const prior = !current && !message.reset ? await get(jobKey(search)) : null;
      const job = current ? current.job : {target: prior?.target || 0, pageEnd: prior?.pageEnd || 0, reset: false};
      job.target = Math.max(job.target, (page + 1) * 15);
      job.pageEnd = Math.max(job.pageEnd, page * 15);
      await put(jobKey(search), {target: job.target, pageEnd: job.pageEnd, reset: job.reset});
      await remove('boothPackError:v1:' + search);
      await ensureAlarm();
      if (!current) launch(search, job);
      return {ok: true};
    });
  }
  async function resumeJobs() {
      const all = await chrome.storage.local.get(null);
      const jobs = Object.entries(all).filter(([key]) => key.startsWith(jobPrefix));
      if (!jobs.length) { await chrome.alarms.clear(alarm); return; }
      await ensureAlarm();
      for (const [key, job] of jobs) {
        const search = key.slice(jobPrefix.length);
        if (validSearch(search) && !runs.has(search) && !BoothPacker.coolingDown(all[cooldownKey(search)])) {
          launch(search, job);
        }
      }
  }
  chrome.alarms.onAlarm.addListener(event => {
    if (event.name === alarm) resumeJobs().catch(console.warn);
  });
  chrome.runtime.onStartup?.addListener(() => { resumeJobs().catch(console.warn); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || changes.filterEnabled?.newValue !== false) return;
    for (const [search, entry] of runs) {
      entry.controller.abort();
      void remove(jobKey(search));
    }
  });
  return {request};
})();
