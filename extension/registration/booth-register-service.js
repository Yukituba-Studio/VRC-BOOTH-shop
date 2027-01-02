/* BOOTH側の登録ボタン用。合言葉はここ（service worker）だけで扱い、ページ側へ渡さない。 */
globalThis.BoothRegisterService = (() => {
  const REGISTER_URL = 'https://booth-shop-registry.kirikabu.workers.dev/register';
  const USER_ID = /^usr_[a-z0-9_-]{1,64}$/i;
  const SECRET = /^VRCB_[A-Za-z0-9_-]{43}$/;
  const RECENT_MS = 60 * 60 * 1000; // 公開一覧へ反映されるまでの間、登録済みとして扱う
  const pending = new Map();

  const get = async key => (await chrome.storage.local.get(key))[key];

  async function identity() {
    const userId = await get('ratingIdentityUserId');
    if (typeof userId !== 'string' || !USER_ID.test(userId)) return null;
    const secret = await get('registrationSecret:' + userId);
    return typeof secret === 'string' && SECRET.test(secret) ? {userId, secret} : null;
  }

  async function shops() {
    try { return await registry(); }
    catch {
      const cache = await get('registryCache');
      return Array.isArray(cache?.shops) ? cache.shops : [];
    }
  }

  async function displayName(userId, list) {
    const stored = await get('registrationName:' + userId);
    if (typeof stored === 'string' && stored.trim()) return stored.trim();
    // 名前を保存する前から連携している人は、過去の登録の名前を使う
    const mine = list.flatMap(shop => shop.registeredBy)
      .filter(person => person.id === userId && person.name)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return mine[0]?.name || '';
  }

  async function status(key) {
    const user = await identity();
    if (!user) return {ok: true, linked: false, registered: false};
    const recent = (await get('boothRegistered:' + user.userId))?.[key];
    if (recent && Date.now() - recent.at < RECENT_MS)
      return {ok: true, linked: true, registered: true,
        me: {id: user.userId, name: recent.name, at: '', ...(recent.anonymous ? {anonymous: true} : {})}};
    const shop = (await shops()).find(item => item.key === key);
    return {ok: true, linked: true,
      registered: !!shop?.registeredBy.some(person => person.id === user.userId)};
  }

  function reason(code, message) {
    if (message === 'ERROR: invalid registration passphrase')
      return '合言葉が無効です。VRChatプロフィールで本人確認をやり直してください。';
    if (message === 'ERROR: this account is banned') return 'このアカウントは登録できません。';
    if (message === 'ERROR: registration failed' || message === 'ERROR: registration credential check failed')
      return '登録できませんでした。時間をおいてもう一度お試しください。';
    if (/^登録が短時間に集中しています。約\d+分後にもう一度お試しください。$/.test(message)) return message;
    if (message?.startsWith('Userランク以上のアカウントの登録だけ反映されます。'))
      return 'Userランク以上のアカウントの登録だけ反映されます。ランクが上がった後に、もう一度お試しください。';
    if (message?.startsWith('現在ランク確認ができません。') || message?.startsWith('VRChat APIが認証を拒否しました。'))
      return '現在ランク確認ができません。時間をおいてもう一度お試しください。';
    return '登録できませんでした (HTTP ' + code + ')';
  }

  async function send(key) {
    const user = await identity();
    if (!user) return {ok: false, linked: false};
    const name = await displayName(user.userId, await shops());
    if (!name) return {ok: false, linked: true,
      error: 'VRCの名前を確認できません。自分のVRChatプロフィールを一度開いてから、もう一度押してください。'};
    const anonymous = await get('anonymousRegistrationEnabled:' + user.userId) === true;
    let response, message;
    try {
      response = await fetch(REGISTER_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({shop: BoothRegistry.shopUrl(key), name,
          userId: user.userId, secret: user.secret, anonymous}),
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(30000)
      });
      message = (await response.text()).trim();
    } catch {
      return {ok: false, linked: true, error: '通信できませんでした。時間をおいてもう一度お試しください。'};
    }
    if (!response.ok || !/^(?:OK|DUPLICATE)(?:\s|\(|$)/.test(message))
      return {ok: false, linked: true, error: reason(response.status, message)};
    const storageKey = 'boothRegistered:' + user.userId;
    const recent = Object.fromEntries(Object.entries(await get(storageKey) || {})
      .filter(([, value]) => Date.now() - value.at < RECENT_MS));
    recent[key] = {at: Date.now(), name, anonymous};
    await chrome.storage.local.set({[storageKey]: recent});
    return {ok: true, linked: true};
  }

  function submit(key) {
    if (!pending.has(key)) pending.set(key, send(key).finally(() => pending.delete(key)));
    return pending.get(key);
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    const action = {'boothRegister:status': status, 'boothRegister:submit': submit}[message?.type];
    if (!action) return false;
    const key = BoothRegistry.shopKey('https://' + message.shopKey + '.booth.pm/');
    if (!key || key !== message.shopKey) { reply({ok: false}); return false; }
    action(key).then(reply, () => reply({ok: false}));
    return true;
  });

  return {status, submit};
})();
