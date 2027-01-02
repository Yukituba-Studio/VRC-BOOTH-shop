importScripts('common.js', 'booth/page.js');
importScripts('pack-core.js', 'pack-worker.js');
importScripts('ratings/model.js', 'ratings/selection.js', 'ratings/trends.js', 'ratings/service.js');
importScripts('notices/center.js');
importScripts('registration/booth-register-service.js');

const REGISTRY_URL = 'https://2bakihsmt-ctrl.github.io/KI_VRCBOOTH/shops.json';
const UPDATE_INFO_URL = 'https://booth-shop-registry.kirikabu.workers.dev/update-info';
const TTL = 10 * 60 * 1000;
const META_TTL = 24 * 60 * 60 * 1000;
let loading = null;
let lastFailure = 0;
const shopInfoBackfills = new Set();

async function downloadLanguage(locale) {
  if (!['en', 'ko', 'yue', 'zh-CN', 'es', 'pt-BR', 'de', 'fr', 'ru', 'id', 'th'].includes(locale))
    throw new Error('Unsupported language');
  const key = 'languageDownload:v1:' + locale;
  const saved = await chrome.storage.local.get(key);
  if (saved[key] && Object.hasOwn(saved[key], 'このショップを登録')) return saved[key];
  const response = await fetch('https://2bakihsmt-ctrl.github.io/KI_VRCBOOTH/lang/' + locale + '.json',
    {cache:'no-cache', signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('Language download failed');
  const data = await response.json();
  if (data?.format !== 1 || data.locale !== locale || !data.messages ||
      typeof data.messages !== 'object' || Array.isArray(data.messages)) throw new Error('Invalid language');
  const messages = Object.fromEntries(Object.entries(data.messages).filter(([, value]) => typeof value === 'string'));
  await chrome.storage.local.set({[key]:messages});
  return messages;
}

async function registry() {
  const {registryCache} = await chrome.storage.local.get('registryCache');
  if (registryCache && registryCache.schema === 3 && Date.now() - registryCache.at < TTL && !lastFailure) return registryCache.shops;
  if (lastFailure && Date.now() - lastFailure < 60000) throw new Error('Retry later');
  if (!loading) {
    loading = (async () => {
      try {
        const response = await fetch(REGISTRY_URL, {cache: 'no-store', signal: AbortSignal.timeout(15000)});
        if (!response.ok) throw new Error('Registry HTTP ' + response.status);
        const shops = BoothRegistry.normalize(await response.json());
        await chrome.storage.local.set({registryCache: {schema: 3, at: Date.now(), shops}});
        lastFailure = 0;
        return shops;
      } catch (error) {
        lastFailure = Date.now();
        throw error;
      } finally { loading = null; }
    })();
  }
  return loading;
}

const metaLoads = new Map();
async function metadata(key) {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(key) || key === 'www') throw new Error('Invalid shop');
  const storageKey = 'meta:' + key;
  const cached = (await chrome.storage.local.get(storageKey))[storageKey];
  if (cached && cached.schema === 3 && Date.now() - cached.at < (cached.title || cached.image ? META_TTL : TTL)) return cached;
  if (!metaLoads.has(key)) {
    const task = (async () => {
      let result = {schema: 3, title: '', image: '', at: Date.now()};
      try {
        const url = BoothRegistry.shopUrl(key);
        const response = await fetch(url, {credentials: 'omit', signal: AbortSignal.timeout(12000)});
        if (response.ok) {
          const html = await response.text();
          const metadata = BoothPage.shopMetadata(html, url);
          result = {schema: 3, title: metadata.title, image: metadata.image, at: Date.now()};
        }
      } catch {}
      await chrome.storage.local.set({[storageKey]: result});
      return result;
    })().finally(() => metaLoads.delete(key));
    metaLoads.set(key, task);
  }
  return metaLoads.get(key);
}

function backfillThumbnail(value) {
  try {
    const url = new URL(value);
    if (typeof value !== 'string' || value.length > 2048 || url.protocol !== 'https:' ||
        url.hostname !== 'booth.pximg.net' || url.username || url.password || url.port) return '';
    return url.href;
  } catch { return ''; }
}

async function backfillShopInfo(key, shop, meta) {
  if (!shop || typeof shop.shopName !== 'string' || typeof shop.thumbnailUrl !== 'string') return;
  const shopName = typeof meta.title === 'string' ? meta.title.trim() : '';
  const thumbnail = backfillThumbnail(meta.image);
  const needsName = !!shopName && shop.shopName !== shopName;
  const needsThumbnail = !!thumbnail && shop.thumbnailUrl !== thumbnail;
  if (!needsName && !needsThumbnail) return;

  if (shopInfoBackfills.has(key)) return;
  shopInfoBackfills.add(key);
  const storageKey = 'shopInfoSent:' + key;
  try {
    const stored = await chrome.storage.local.get(storageKey);
    const signature = JSON.stringify({shopName, thumbnail});
    if (stored[storageKey] === signature) return;

    const response = await fetch(UPDATE_INFO_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        shop: BoothRegistry.shopUrl(key),
        shopName,
        thumbnail
      }),
      credentials: 'omit',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {
      console.warn('Shop info update failed', response.status);
      return;
    }
    await chrome.storage.local.set({[storageKey]: signature});
  } catch (error) {
    console.warn('Shop info update failed', String(error && error.message || error));
  } finally {
    shopInfoBackfills.delete(key);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target === 'pack-parser') return false;
  if (String(message.type).startsWith('boothRegister:')) return false;
  (async () => {
    if (message.type === 'language:download') {
      try { return {ok:true, messages:await downloadLanguage(message.locale)}; }
      catch { return {ok:false}; }
    }
    if (message.type === 'notice:read') { await NoticeCenter.read(); return {ok:true}; }
    if (message.type === 'notice:report' || message.type === 'notice:clear') {
      if (!['rank','read','send','anonymous'].includes(message.id)) return {ok:false};
      if (message.type === 'notice:report') await NoticeCenter.report(message.id);
      else await NoticeCenter.clear(message.id);
      return {ok:true};
    }
    if (message.type === 'stars:load' || message.type === 'stars:submit' ||
        message.type === 'stars:delete') {
      const result = await StarService.handle(message);
      if (message.type === 'stars:submit') {
        if (result.ok) await NoticeCenter.clear('send').catch(() => {});
        else await NoticeCenter.report('send').catch(() => {});
      }
      return result;
    }
    if (message.type === 'pack-request') return BoothPackWorker.request(message, sender);
    if (message.type === 'registry:badge') {
      try { return {ok:true, shops:await registry()}; }
      catch { return {ok:false}; }
    }
    if (message.type === 'state') {
      const {filterEnabled = true} = await chrome.storage.local.get('filterEnabled');
      const {highlightMode = false} = await chrome.storage.local.get('highlightMode');
      if (highlightMode) {
        const {registryCache} = await chrome.storage.local.get('registryCache');
        return Array.isArray(registryCache?.shops)
          ? {ok:true, filterEnabled:false, shops:registryCache.shops,
            registryCurrent:registryCache.schema === 3 && Date.now() - registryCache.at < TTL}
          : {ok:false, filterEnabled:false};
      }
      try { return {ok: true, filterEnabled, shops: await registry(), registryCurrent:true}; }
      catch {
        const {registryCache} = await chrome.storage.local.get('registryCache');
        return registryCache?.schema === 3 && Array.isArray(registryCache.shops)
          ? {ok:true, filterEnabled, shops:registryCache.shops, registryCurrent:false, stale:true}
          : {ok:false, filterEnabled};
      }
    }
    if (message.type === 'toggle' && typeof message.enabled === 'boolean') {
      await chrome.storage.local.set({filterEnabled: message.enabled});
      return {ok: true};
    }
    if (message.type === 'metadata') {
      const meta = await metadata(message.key);
      await backfillShopInfo(message.key, message.shopInfo, meta);
      return {ok: true, meta};
    }
    if (message.type === 'registration:shop-from-item') {
      if (typeof message.itemId !== 'string' || !/^\d{1,20}$/.test(message.itemId))
        return {ok:false};
      const itemUrl = 'https://booth.pm/ja/items/' + message.itemId;
      const response = await fetch(itemUrl, {
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) return {ok:false};
      const shopUrl = BoothPage.productShopUrl(await response.text(), itemUrl);
      return shopUrl ? {ok:true, shopUrl} : {ok:false};
    }
    return {ok: false};
  })().then(reply, () => reply({ok: false}));
  return true;
});
