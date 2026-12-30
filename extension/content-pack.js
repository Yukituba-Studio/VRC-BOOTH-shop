(() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; },
    attr:(el, key, value) => { el.setAttribute(key, value); return value; }
  };
  if (!BoothPage.isSearchPage(location)) return;
  const search = BoothPacker.conditionKey(location.href);
  const page = BoothPacker.pageNumber(location.href) || 1;
  const cacheKey = 'boothPack:v3:' + search;
  const cooldownKey = 'boothPackCooldown:v1:' + search;
  const errorKey = 'boothPackError:v1:' + search;
  let active = false, generation = 0, revision = 0, readRevision = 0;
  let list, originals, controls, status, ids = null, signature = '';
  function mount() {
    const first = BoothPage.firstItemCard(document);
    if (!first) return false;
    list = first.parentElement;
    originals = Array.from(list.childNodes);
    controls = document.createElement('div');
    controls.className = 'vrbooth-pack-controls';
    status = document.createElement('span');
    status.setAttribute('role', 'status');
    controls.append(status);
    list.before(controls);
    ids = null;
    return true;
  }
  function render(snapshot) {
    if (!list) return;
    const items = Array.isArray(snapshot?.entries) ?
      snapshot.entries.slice((page - 1) * 15, page * 15) : [];
    const nextIds = items.map(x => x.id).join(',');
    if (ids === nextIds) return;
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const template = document.createElement('template');
      template.innerHTML = item.html;
      if (template.content.firstElementChild) fragment.append(template.content.firstElementChild);
    }
    list.replaceChildren(fragment);
    ids = nextIds;
  }
  async function read() {
    const rev = ++readRevision, token = generation;
    let saved;
    try { saved = await chrome.storage.local.get([cacheKey, cooldownKey, errorKey]); }
    catch { return; }
    if (!active || token !== generation || rev !== readRevision) return;
    const snapshot = saved[cacheKey];
    render(snapshot);
    const progress = (snapshot?.checked || 0) + 'ページ確認' +
      (snapshot?.complete ? '（すべて確認済み）' : '') + '、' + (snapshot?.entries?.length || 0) + '件';
    const until = saved[cooldownKey];
    const message = BoothPacker.coolingDown(until) ?
      'BOOTHの応答制限により停止しました（' + new Date(until).toLocaleTimeString() + 'まで自動収集を休止）' :
      saved[errorKey] || '';
    if (status) ui.assign(status, progress + (message ? ' · ' + message : ''));
  }
  async function request(reset = false) {
    try {
      const response = await chrome.runtime.sendMessage({type: 'pack-request', reset});
      if (!response?.ok && active && status) ui.assign(status, '収集を開始できませんでした');
    } catch { if (active && status) ui.assign(status, '収集を開始できませんでした'); }
    if (active) await read();
  }
  function unmount() {
    generation++;
    if (list?.isConnected) list.replaceChildren(...originals);
    controls?.remove();
    list = controls = status = null;
    ids = null;
  }
  async function refresh() {
    const rev = ++revision;
    let response;
    try { response = await chrome.runtime.sendMessage({type: 'state'}); } catch {}
    if (rev !== revision) return;
    const next = response?.ok && response.filterEnabled ?
      JSON.stringify(response.shops.map(s => s.key).sort()) : '';
    if (!next) {
      if (active) { active = false; unmount(); }
      return;
    }
    if (active && signature === next && list?.isConnected) return;
    if (active) unmount();
    active = true; signature = next;
    const token = ++generation;
    if (!mount()) return;
    await read();
    if (active && token === generation) await request();
  }
  new MutationObserver(() => {
    if (active && !list?.isConnected && BoothPage.firstItemCard(document)) refresh();
  }).observe(document.documentElement, {childList: true, subtree: true});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (active && (cacheKey in changes || cooldownKey in changes || errorKey in changes)) read();
    if ('filterEnabled' in changes || 'registryCache' in changes) refresh();
  });
  setInterval(refresh, 10 * 60 * 1000);
  refresh();
})();
