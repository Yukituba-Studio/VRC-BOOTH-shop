(() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; },
    attr:(el, key, value) => { el.setAttribute(key, value); return value; }
  };
const enabled = document.getElementById('enabled');
const status = document.getElementById('status');
const list = document.getElementById('shops');
const recentTab = document.getElementById('tab-recent');
const popularTab = document.getElementById('tab-popular');
let sortMode = 'recent';
let statusSummary = null;
let currentRows = [];
let highlightMode = false;
let generation = 0, activeMetadata = 0;
let metadataQueue = [];
const metadataByKey = new Map();
const pager = PagedList.create(list, createRow, 76, 420);
const visibility = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    visibility.unobserve(entry.target);
    activateRow(entry.target.shopImageData);
  }
}, {root:list}) : null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'highlightMode' in changes) highlightMode = !!changes.highlightMode.newValue;
});

function sortRows(rows, mode) {
  const date = row => Date.parse(row.shop.lastRegisteredAt) || 0;
  const count = row => Array.isArray(row.shop.registeredBy) ? row.shop.registeredBy.length : 0;
  return [...rows].sort((a, b) =>
    (mode === 'popular' ? count(b) - count(a) : 0) || date(b) - date(a));
}
function renderOrder() {
  generation++;
  metadataQueue = [];
  visibility?.disconnect();
  pager.reset(sortRows(currentRows, sortMode));
}
function selectTab(mode, focus = false) {
  sortMode = mode;
  const selected = mode === 'popular' ? popularTab : recentTab;
  for (const tab of [recentTab, popularTab]) {
    tab.setAttribute('aria-selected', String(tab === selected));
    tab.tabIndex = tab === selected ? 0 : -1;
  }
  list.setAttribute('aria-labelledby', selected.id);
  renderOrder();
  list.scrollTop = 0;
  if (focus) selected.focus();
}
recentTab.addEventListener('click', () => selectTab('recent'));
popularTab.addEventListener('click', () => selectTab('popular'));
for (const tab of [recentTab, popularTab]) {
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const mode = event.key === 'Home' ? 'recent' : event.key === 'End' ? 'popular' :
      sortMode === 'recent' ? 'popular' : 'recent';
    selectTab(mode, true);
  });
}

function createRow({shop}) {
    const row = document.createElement('a');
    row.className = 'shop';
    row.href = shop.shopUrl;
    row.target = '_blank';
    row.rel = 'noopener noreferrer';
    const img = ShopImages.create(48);
    const body = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = BoothRegistry.displayName(shop);
    const count = document.createElement('div');
    count.className = 'count';
    ui.assign(count, '登録者 ' + shop.registeredBy.length + ' 人');
    body.append(name, count);
    row.append(img, body);
    row.shopImageData = {shop, img, name, generation};
    if (visibility) visibility.observe(row);
    else activateRow(row.shopImageData);
    return row;
}
function activateRow(data) {
  if (!data || data.generation !== generation) return;
  ShopImages.set(data.img, data.shop.thumbnailUrl);
  // Reading the local metadata cache does not fetch shop pages in highlight mode.
  chrome.storage.local.get('meta:' + data.shop.key).then(saved => {
    if (data.generation !== generation || data.name.textContent !== data.shop.key) return;
    data.name.textContent = BoothRegistry.displayName(data.shop, saved['meta:' + data.shop.key]?.title);
  }).catch(() => {});
  if (!highlightMode) {
    metadataQueue.push(data);
    pumpMetadata();
  }
}
function pumpMetadata() {
  while (!highlightMode && activeMetadata < 4 && metadataQueue.length) {
    const {shop, img, name, generation: current} = metadataQueue.shift();
    activeMetadata++;
    (async () => {
      try {
        if (!metadataByKey.has(shop.key)) metadataByKey.set(shop.key, chrome.runtime.sendMessage({
          type: 'metadata', key: shop.key,
          shopInfo: {shopName: shop.shopName, thumbnailUrl: shop.thumbnailUrl}
        }).catch(() => null));
        const reply = await metadataByKey.get(shop.key);
        if (current !== generation || !reply || !reply.ok) return;
        name.textContent = BoothRegistry.displayName(shop, reply.meta?.title);
        if (reply.meta.image && reply.meta.image !== shop.thumbnailUrl) ShopImages.set(img, reply.meta.image);
      } catch { /* Keep the JSON name and placeholder. */ }
    })().finally(() => { activeMetadata--; pumpMetadata(); });
  }
}
function draw(shops) {
  currentRows = shops.map(shop => ({shop}));
  renderOrder();
}
function shopStatus(label, shops) {
  statusSummary = {label, shops};
  const people = BoothRegistry.userCount(shops);
  return label + ' ' + shops.length + ' ショップ　登録者 ' + people + '人';
}
globalThis.addEventListener?.('languagechange', () => {
  if (statusSummary) ui.assign(status, shopStatus(statusSummary.label, statusSummary.shops));
});
enabled.addEventListener('change', async () => {
  try {
    const reply = await chrome.runtime.sendMessage({type: 'toggle', enabled: enabled.checked});
    if (!reply || !reply.ok) throw new Error();
  } catch { ui.assign(status, '設定を保存できませんでした。'); }
});
(async () => {
  try {
    const saved = await chrome.storage.local.get(['highlightMode','registryCache','filterEnabled']);
    highlightMode = !!saved.highlightMode;
    if (highlightMode) {
      enabled.checked = false;
      const shops = saved.registryCache?.shops;
      ui.assign(status, Array.isArray(shops) ? shopStatus('保存済み', shops) :
        '保存済みショップ一覧がありません。');
      if (Array.isArray(shops)) draw(shops);
      return;
    }
    const state = await chrome.runtime.sendMessage({type: 'state'});
    enabled.checked = !!state?.filterEnabled;
    if (!state?.ok) { ui.assign(status, '一覧を取得できませんでした。検索結果は変更しません。'); return; }
    ui.assign(status, shopStatus('登録済み', state.shops));
    draw(state.shops);
  } catch { ui.assign(status, '一覧を取得できませんでした。'); }
})();

})();
