(() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; },
    attr:(el, key, value) => { el.setAttribute(key, value); return value; }
  };
  const REGISTRY_URL = 'https://2bakihsmt-ctrl.github.io/KI_VRCBOOTH/shops.json';
  const REGISTER_URL = 'https://booth-shop-registry.kirikabu.workers.dev/register';
  const VERIFICATION_URL = 'https://booth-shop-registry.kirikabu.workers.dev/verification';
  const VERIFY_URL = 'https://booth-shop-registry.kirikabu.workers.dev/verify';
  const ANONYMOUS_URL = 'https://booth-shop-registry.kirikabu.workers.dev/anonymous';
  const PROFILE_PATH = /^\/home\/user\/([^/]+)\/?$/;
  const VERIFICATION_CODE_PATTERN = /^VRCB-[0-9A-F]{16}$/i;
  const REGISTRATION_SECRET_PATTERN = /^VRCB_[A-Za-z0-9_-]{43}$/;
  const ALLOWED_RANKS = new Set(['user', 'known user', 'trusted user', 'veteran user']);
  const RECOGNIZED_RANKS = new Set([...ALLOWED_RANKS, 'visitor', 'new user']);
  const TRUSTED_RANKS = new Set(['trusted user', 'veteran user']);

  let host = null;
  let dismissedPath = '';
  let currentName = '';
  let currentRank = '';
  let shops = [];
  let registryLoaded = false;
  let panel = null;
  let input = null;
  let cardArea = null;
  let shopLookupStatus = '';
  let resolvedShopKey = '';
  let shopLookupSequence = 0;
  let listStatus = null;
  let resultStatus = null;
  let submitButton = null;
  let anonymousToggle = null;
  let anonymousStatus = null;
  let anonymousEnabled = false;
  let anonymousUserId = '';
  let registrationSecret = '';
  let credentialLoaded = false;
  let verificationCode = '';
  let verificationCodeView = null;
  let verificationStatus = null;
  let verificationIssueButton = null;
  let verificationConfirmButton = null;
  let rankNotice = null;
  function notice(action, id) {
    try { void chrome.runtime.sendMessage({type:'notice:' + action, id}).catch(() => {}); } catch {}
  }

  function currentUser() {
    const profile = PROFILE_PATH.exec(location.pathname);
    if (!profile) return null;
    const ownProfile = Array.from(document.querySelectorAll('button'))
      .some(button => button.textContent.trim() === 'Edit Profile');
    if (!ownProfile) return null;

    const id = profile[1];
    const link = Array.from(document.querySelectorAll('a[href^="/home/user/"]')).find(link => {
      let url;
      try { url = new URL(link.href, location.origin); } catch { return false; }
      if (url.origin !== location.origin) return false;
      const match = PROFILE_PATH.exec(url.pathname);
      return match?.[1] === id && !!link.querySelector('h1,h2,h3,h4,h5,h6');
    });
    const heading = link?.querySelector('h1,h2,h3,h4,h5,h6');
    const name = (heading?.textContent || '').trim();
    return name ? {id, name} : null;
  }

  function profileRank() {
    const badges = Array.from(document.querySelectorAll('svg[data-icon="vrchat-shield"]'));
    if (badges.length !== 1) return '';
    return badges[0].parentElement?.innerText?.trim().toLowerCase() || '';
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) ui.assign(element, text);
    return element;
  }

  function anonymousStorageKey(userId) {
    return 'anonymousRegistrationEnabled:' + userId;
  }

  function registrationSecretKey(userId) {
    return 'registrationSecret:' + userId;
  }

  const ratingIdentityUserIdKey = 'ratingIdentityUserId';

  function verificationChallengeKey(userId) {
    return 'registrationVerification:' + userId;
  }

  function updateSubmitButton() {
    if (submitButton) submitButton.disabled = !credentialLoaded || !registrationSecret;
  }

  function updateAnonymousControl() {
    if (anonymousStatus)
      ui.assign(anonymousStatus, '現在の設定: ' + (anonymousEnabled ? '匿名中' : '名前表示中'));
    if (anonymousToggle) {
      ui.assign(anonymousToggle, anonymousEnabled ? '匿名を解除する' : '匿名にする');
      anonymousToggle.disabled = !credentialLoaded || !registrationSecret;
    }
  }

  async function issueVerification(userId) {
    const key = verificationChallengeKey(userId);
    verificationCode = '';
    ui.assign(verificationCodeView, '確認コードを確認中...');
    verificationIssueButton.disabled = true;
    verificationConfirmButton.disabled = true;
    try {
      const saved = await chrome.storage.local.get(key);
      const cached = saved[key];
      if (cached && VERIFICATION_CODE_PATTERN.test(cached.code || '') &&
          Number.isSafeInteger(cached.expiresAt) && cached.expiresAt > Date.now()) {
        verificationCode = cached.code.toUpperCase();
        ui.assign(verificationCodeView, verificationCode);
        ui.assign(verificationStatus, 'コードをプロフィールの自己紹介欄に記載してください。有効期限まで約' +
          Math.ceil((cached.expiresAt - Date.now()) / 60000) + '分です。');
        verificationConfirmButton.disabled = false;
        ui.assign(verificationIssueButton, '確認コードを再表示');
        return;
      }
      if (cached) await chrome.storage.local.remove(key);
      verificationCode = '';
      ui.assign(verificationCodeView, '確認コードを発行中...');
      ui.assign(verificationStatus, 'VRChatプロフィールの自己紹介欄に一時的に記載するコードを発行しています。');
      const response = await fetch(VERIFICATION_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: currentName, userId}),
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        const message = (await response.text()).trim() || 'HTTP ' + response.status;
        throw new Error(message);
      }
      const result = await response.json();
      if (!VERIFICATION_CODE_PATTERN.test(result?.code || ''))
        throw new Error('確認コードの応答が不正です');
      const expiresAt = Number.isSafeInteger(result.expiresAt)
        ? result.expiresAt
        : Date.now() + Math.min(600, Math.max(0, Number(result.expiresInSeconds) || 0)) * 1000;
      if (expiresAt <= Date.now() || expiresAt > Date.now() + 630000)
        throw new Error('確認コードの有効期限が不正です');
      verificationCode = result.code.toUpperCase();
      await chrome.storage.local.set({
        [key]: {code: verificationCode, expiresAt}
      });
      ui.assign(verificationCodeView, verificationCode);
      ui.assign(verificationStatus, 'コードをプロフィールの自己紹介欄に記載し、「プロフィールを確認」を押してください。有効期限まで約' +
        Math.ceil((expiresAt - Date.now()) / 60000) + '分です。');
      verificationConfirmButton.disabled = false;
      ui.assign(verificationIssueButton, '確認コードを再表示');
    } catch (error) {
      ui.assign(verificationCodeView, '');
      ui.assign(verificationStatus, 'エラー: 確認コードを発行できませんでした: ' + String(error && error.message || error));
      notice('report', 'send');
    } finally {
      verificationIssueButton.disabled = false;
    }
  }

  async function loadRegistrationCredential(userId) {
    try {
      const key = registrationSecretKey(userId);
      const saved = await chrome.storage.local.get(key);
      if (!host?.isConnected || anonymousUserId !== userId) return;
      credentialLoaded = true;
      if (typeof saved[key] === 'string' && REGISTRATION_SECRET_PATTERN.test(saved[key])) {
        await chrome.storage.local.set({[ratingIdentityUserIdKey]: userId});
        registrationSecret = saved[key];
        ui.assign(verificationCodeView, '本人確認済み');
        ui.assign(verificationStatus, '合言葉はこの拡張機能に保存されています。再確認すると新しい合言葉に更新できます。');
        verificationConfirmButton.disabled = true;
        ui.assign(verificationIssueButton, '本人確認をやり直す');
      } else {
        registrationSecret = '';
        ui.assign(verificationIssueButton, '確認コードを取得');
        await issueVerification(userId);
      }
      updateSubmitButton();
      updateAnonymousControl();
    } catch (error) {
      credentialLoaded = false;
      ui.assign(verificationStatus, 'エラー: 保存済みの合言葉を読み込めませんでした: ' + String(error && error.message || error));
      updateSubmitButton();
    }
  }

  async function confirmVerification() {
    const user = currentUser();
    if (!user || user.id !== anonymousUserId || !verificationCode) {
      ui.assign(verificationStatus, 'プロフィールと確認コードを確認してください。');
      return;
    }
    verificationIssueButton.disabled = true;
    verificationConfirmButton.disabled = true;
    ui.assign(verificationStatus, 'プロフィールを確認しています。保存内容の反映待ちの場合は数秒かかることがあります。');
    try {
      const response = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: user.name, userId: user.id, code: verificationCode}),
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        const message = (await response.text()).trim() || 'HTTP ' + response.status;
        if (response.status === 403 &&
            message === 'ERROR: verification code is expired, invalid, or already used') {
          await chrome.storage.local.remove(verificationChallengeKey(user.id));
          verificationCode = '';
          await issueVerification(user.id);
          return;
        }
        throw new Error(message);
      }
      const result = await response.json();
      if (!REGISTRATION_SECRET_PATTERN.test(result?.secret || ''))
        throw new Error('合言葉の応答が不正です');
      await chrome.storage.local.remove(verificationChallengeKey(user.id));
      await chrome.storage.local.set({
        [registrationSecretKey(user.id)]: result.secret,
        [ratingIdentityUserIdKey]: user.id,
      });
      registrationSecret = result.secret;
      credentialLoaded = true;
      verificationCode = '';
      ui.assign(verificationCodeView, '本人確認済み');
      ui.assign(verificationStatus, '本人確認が完了し、合言葉を拡張機能に保存しました。プロフィールから確認コードを削除してください。');
      ui.assign(verificationIssueButton, '本人確認をやり直す');
      notice('clear', 'send');
      updateSubmitButton();
      updateAnonymousControl();
    } catch (error) {
      const message = String(error && error.message || error);
      ui.assign(verificationStatus, message.includes('プロフィール保存の反映待ち')
        ? message + ' コードはそのままです。数秒待ってから「プロフィールを確認」をもう一度押してください。'
        : 'エラー: 本人確認できませんでした: ' + message);
      notice('report', 'send');
    } finally {
      verificationIssueButton.disabled = false;
      verificationConfirmButton.disabled = !verificationCode;
    }
  }

  async function clearCredentialAndReverify(userId) {
    try {
      await chrome.storage.local.remove(registrationSecretKey(userId));
    } catch (error) {
      ui.assign(resultStatus, 'エラー: 保存済みの合言葉を削除できませんでした: ' +
        String(error && error.message || error));
      return;
    }
    registrationSecret = '';
    credentialLoaded = true;
    updateSubmitButton();
    updateAnonymousControl();
    await issueVerification(userId);
  }

  async function loadAnonymousSetting(userId) {
    try {
      const key = anonymousStorageKey(userId);
      const saved = await chrome.storage.local.get(key);
      if (!host?.isConnected || anonymousUserId !== userId) return;
      anonymousEnabled = saved[key] === true;
      updateAnonymousControl();
      updateSubmitButton();
    } catch (error) {
      if (resultStatus && host?.isConnected)
        ui.assign(resultStatus, 'エラー: 匿名設定を読み込めませんでした: ' +
          String(error && error.message || error));
    }
  }

  async function toggleAnonymous() {
    const user = currentUser();
    const rank = profileRank();
    if (!user || user.id !== anonymousUserId || !TRUSTED_RANKS.has(rank) || !registrationSecret) {
      ui.assign(resultStatus, 'エラー: Trusted User 以上の自分のプロフィールを確認してください');
      return;
    }
    const next = !anonymousEnabled;
    anonymousToggle.disabled = true;
    submitButton.disabled = true;
    ui.assign(resultStatus, '匿名設定を更新中...');
    notice('report', 'anonymous');
    try {
      const response = await fetch(ANONYMOUS_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: user.name,
          userId: user.id,
          secret: registrationSecret,
          on: next
        }),
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(15000)
      });
      const message = (await response.text()).trim();
      if (response.status === 403 && message === 'ERROR: invalid registration passphrase') {
        await clearCredentialAndReverify(user.id);
        ui.assign(resultStatus, '合言葉が無効です。本人確認をやり直してください。');
        return;
      }
      if (!response.ok || message !== 'OK')
        throw new Error(message || 'HTTP ' + response.status);
      notice('clear', 'send');

      anonymousEnabled = next;
      updateAnonymousControl();
      try {
        await chrome.storage.local.set({[anonymousStorageKey(user.id)]: anonymousEnabled});
        ui.assign(resultStatus, 'OK: 匿名設定を更新しました');
      } catch (error) {
        ui.assign(resultStatus, 'エラー: Workerの設定は更新されましたが、端末に保存できませんでした: ' +
          String(error && error.message || error));
      }
    } catch (error) {
      notice('report', 'send');
      ui.assign(resultStatus, 'エラー: ' + String(error && error.message || error));
    } finally {
      notice('clear', 'anonymous');
      if (host?.isConnected) {
        updateAnonymousControl();
        updateSubmitButton();
      }
    }
  }

  function buildPanel(userId) {
    anonymousUserId = userId;
    host = document.createElement('div');
    host.id = 'booth-vrchat-register-panel';
    const shadow = host.attachShadow({mode: 'open'});
    const style = makeElement('style');
    ui.assign(style, `
      :host{position:fixed;right:16px;bottom:16px;z-index:2147483646;color:#202124;font:14px/1.5 system-ui,sans-serif}
      .panel{box-sizing:border-box;width:min(360px,calc(100vw - 32px));max-height:75vh;overflow:auto;padding:16px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 3px 16px #0003}
      .close{float:right;border:0;background:transparent;cursor:pointer;font-size:20px;color:#475569}
      h2{margin:0 28px 12px 0;font-size:18px}
      .name{margin:0 0 12px;color:#475569;overflow-wrap:anywhere}
      label{display:block;margin:10px 0 4px;font-weight:600}
      input{box-sizing:border-box;width:100%;padding:9px 10px;border:1px solid #cbd5e1;border-radius:7px;font:inherit}
      .submit{width:100%;margin-top:10px;padding:9px 12px;border:0;border-radius:7px;background:#2563eb;color:#fff;font:inherit;font-weight:600;cursor:pointer}
      .submit:disabled{opacity:.6;cursor:wait}
      .anonymous-toggle{margin-top:10px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#202124;font:inherit;cursor:pointer}
      .anonymous-toggle:disabled{opacity:.6;cursor:wait}
      .anonymous-status{margin:5px 0 0;font-size:12px;color:#475569}
      .verification{margin:10px 0;padding:10px;background:#f8fafc;border-radius:8px}
      .verification-code{display:block;margin:6px 0;font-size:16px;font-weight:700;overflow-wrap:anywhere}
      .verification-status{margin:5px 0;font-size:12px;color:#475569}
      .verification button{margin:5px 5px 0 0;padding:6px 9px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#202124;font:inherit;cursor:pointer}
      .verification button:disabled{opacity:.6;cursor:wait}
      .note,.list-status,.result{margin:9px 0 0;font-size:12px;color:#475569}
      .result:empty,.list-status:empty{display:none}
      .registered{display:flex;align-items:center;gap:10px;margin:0 0 12px;padding:9px;border:1px solid #e2e8f0;border-radius:9px;color:inherit;text-decoration:none}
      .registered:hover{border-color:#2563eb}
      .thumb{width:64px;height:64px;flex:none;border-radius:7px;object-fit:cover;background:#e2e8f0}
      .shop-name{font-weight:600;overflow-wrap:anywhere}
      .count{font-size:12px;color:#475569}
      .confirm{margin:0 0 5px;font-weight:600}
    `);
    panel = makeElement('section', 'panel');
    ui.attr(panel, "aria-label", 'ショップ登録');
    const close = makeElement('button', 'close', '×');
    close.type = 'button';
    ui.attr(close, "aria-label", '閉じる');
    close.addEventListener('click', () => {
      dismissedPath = location.pathname;
      host.remove();
      host = null;
      panel = input = cardArea = listStatus = resultStatus = submitButton = null;
      shopLookupStatus = resolvedShopKey = '';
      shopLookupSequence++;
      anonymousToggle = anonymousStatus = null;
      verificationCodeView = verificationStatus = verificationIssueButton = verificationConfirmButton = null;
      verificationCode = registrationSecret = '';
      credentialLoaded = false;
    });
    cardArea = makeElement('div', 'card-area');
    const title = makeElement('h2', '', 'ショップを登録する');
    const name = makeElement('p', 'name');
    ui.assign(name, '表示名: ' + currentName);
    const form = makeElement('form', 'form');
    const label = makeElement('label', '', 'BOOTHショップのリンク');
    input = makeElement('input');
    input.type = 'url';
    input.required = true;
    ui.attr(input, "placeholder", 'ショップURLまたはBOOTH商品URL');
    input.autocomplete = 'url';
    ui.attr(input, "aria-label", 'BOOTHショップのリンク');
    input.addEventListener('input', handleShopInput);
    verificationCodeView = makeElement('code', 'verification-code', '確認コードを準備しています...');
    verificationStatus = makeElement('p', 'verification-status');
    const verificationBox = makeElement('div', 'verification');
    verificationIssueButton = makeElement('button', 'verification-issue', '確認コードを再発行');
    verificationIssueButton.type = 'button';
    verificationIssueButton.addEventListener('click', () => issueVerification(userId));
    verificationConfirmButton = makeElement('button', 'verification-confirm', 'プロフィールを確認');
    verificationConfirmButton.type = 'button';
    verificationConfirmButton.disabled = true;
    verificationConfirmButton.addEventListener('click', confirmVerification);
    verificationBox.append(
      makeElement('strong', '', '初回本人確認'),
      verificationCodeView,
      verificationStatus,
      verificationIssueButton,
      verificationConfirmButton
    );
    const formFields = [label, input, verificationBox];
    anonymousToggle = anonymousStatus = null;
    if (TRUSTED_RANKS.has(currentRank)) {
      anonymousToggle = makeElement('button', 'anonymous-toggle', '匿名にする');
      anonymousToggle.type = 'button';
      anonymousToggle.disabled = true;
      anonymousToggle.addEventListener('click', toggleAnonymous);
      anonymousStatus = makeElement('p', 'anonymous-status', '匿名設定を読み込み中...');
      formFields.push(anonymousToggle, anonymousStatus);
    }
    submitButton = makeElement('button', 'submit', '登録する');
    submitButton.type = 'submit';
    submitButton.disabled = true;
    listStatus = makeElement('p', 'list-status');
    listStatus.setAttribute('role', 'status');
    resultStatus = makeElement('p', 'result');
    resultStatus.setAttribute('role', 'status');
    resultStatus.setAttribute('aria-live', 'polite');
    const note = makeElement('p', 'note', 'Userランク以上が対象です。初回はプロフィール確認後に登録できます。');
    form.addEventListener('submit', submit);
    label.htmlFor = 'booth-shop-url';
    input.id = 'booth-shop-url';
    form.append(...formFields, submitButton, note, listStatus, resultStatus);
    panel.append(close, cardArea, title, name, form);
    shadow.append(style, panel);
    document.body.append(host);
    loadRegistry();
    loadAnonymousSetting(userId);
    loadRegistrationCredential(userId);
  }

  function renderRegisteredShop() {
    if (!cardArea) return;
    cardArea.replaceChildren();
    if (shopLookupStatus) {
      cardArea.append(makeElement('p', 'confirm', shopLookupStatus));
      return;
    }
    const key = BoothRegistry.shopKey(input.value.trim());
    if (!key) return;
    const shop = registryLoaded ? shops.find(item => item.key === key) : null;
    if (!shop && key !== resolvedShopKey) return;
    const confirm = makeElement('p', 'confirm', 'このショップですか？');
    const card = makeElement('a', 'registered');
    card.href = shop?.shopUrl || BoothRegistry.shopUrl(key);
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
    card.append(ShopImages.create(64, shop?.thumbnailUrl || ''));
    const details = makeElement('span', 'details');
    const registeredBy = shop?.registeredBy || [];
    details.append(
      makeElement('span', 'shop-name', shop?.shopName || key),
      makeElement('br'),
      makeElement('span', 'count', '登録人数 ' + registeredBy.length + ' 人')
    );
    card.append(details);
    cardArea.append(confirm, card);
  }

  function handleShopInput() {
    const value = input.value.trim();
    const itemId = BoothRegistry.itemId(value);
    resolvedShopKey = '';
    shopLookupStatus = '';
    const sequence = ++shopLookupSequence;
    if (!itemId) {
      renderRegisteredShop();
      return;
    }
    shopLookupStatus = '商品ページからショップを確認しています...';
    renderRegisteredShop();
    chrome.runtime.sendMessage({type:'registration:shop-from-item', itemId}).then(result => {
      if (sequence !== shopLookupSequence || !cardArea || input.value.trim() !== value) return;
      const key = result?.ok ? BoothRegistry.shopKey(result.shopUrl) : null;
      if (key) {
        resolvedShopKey = key;
        input.value = BoothRegistry.shopUrl(key);
        shopLookupStatus = '';
      } else {
        shopLookupStatus =
          '商品ページからショップリンクを取得できませんでした。BOOTHショップのリンクを入力してください。';
      }
      renderRegisteredShop();
    }).catch(() => {
      if (sequence !== shopLookupSequence || !cardArea || input.value.trim() !== value) return;
      shopLookupStatus =
        '商品ページからショップリンクを取得できませんでした。BOOTHショップのリンクを入力してください。';
      renderRegisteredShop();
    });
  }

  async function loadRegistry() {
    try {
      const response = await fetch(REGISTRY_URL, {
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      shops = BoothRegistry.normalize(await response.json());
      registryLoaded = true;
      if (listStatus && host?.isConnected) ui.assign(listStatus, '');
      renderRegisteredShop();
    } catch (error) {
      const message = '登録済みショップ一覧を取得できませんでした: ' +
        String(error && error.message || error);
      if (listStatus && host?.isConnected) ui.assign(listStatus, message);
    }
  }

  async function submit(event) {
    event.preventDefault();
    const user = currentUser();
    const rank = profileRank();
    const key = BoothRegistry.shopKey(input.value.trim());
    if (!user || !ALLOWED_RANKS.has(rank) || !key || !registrationSecret) {
      ui.assign(resultStatus, 'エラー: Userランク以上の自分のプロフィール、ショップURL、本人確認を確認してください');
      return;
    }
    currentName = user.name;
    ui.assign(panel.querySelector('.name'), '表示名: ' + currentName);
    submitButton.disabled = true;
    ui.assign(resultStatus, '送信中...');
    try {
      const response = await fetch(REGISTER_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
        shop: BoothRegistry.shopUrl(key),
        name: currentName,
        userId: user.id,
        secret: registrationSecret,
        anonymous: anonymousEnabled
        }),
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.timeout(15000)
      });
      const message = (await response.text()).trim();
      if (response.ok && /^(?:OK|DUPLICATE)(?:\b|\s|\()/i.test(message)) notice('clear', 'send');
      else notice('report', 'send');
      if (response.ok && /^OK(?:\b|\s|\()/.test(message)) {
        if (resultStatus && host?.isConnected) ui.assign(resultStatus, 'OK: 登録しました');
      } else if (response.ok && /^DUPLICATE(?:\b|\s|\()/.test(message)) {
        if (resultStatus && host?.isConnected) ui.assign(resultStatus, 'DUPLICATE: このアカウントは登録済みです');
      } else if (response.status === 403 && message === 'ERROR: invalid registration passphrase') {
        await clearCredentialAndReverify(user.id);
        if (resultStatus && host?.isConnected)
          ui.assign(resultStatus, '合言葉が無効です。本人確認をやり直してください。');
      } else {
        if (resultStatus && host?.isConnected)
          ui.assign(resultStatus, 'エラー: ' + (message || 'HTTP ' + response.status));
      }
    } catch (error) {
      notice('report', 'send');
      if (resultStatus && host?.isConnected)
        ui.assign(resultStatus, 'エラー: ' + String(error && error.message || error));
    } finally {
      if (submitButton && host?.isConnected) submitButton.disabled = false;
    }
  }

  function refresh() {
    if (dismissedPath && dismissedPath !== location.pathname) dismissedPath = '';
    const user = currentUser();
    const rank = profileRank();
    const unknownRank = !!user && !RECOGNIZED_RANKS.has(rank);
    if ((user || rankNotice === true) && unknownRank !== rankNotice) {
      rankNotice = unknownRank;
      notice(unknownRank ? 'report' : 'clear', 'rank');
    }
    if (!user || !ALLOWED_RANKS.has(rank) || dismissedPath === location.pathname || !document.body) {
      if (host) host.remove();
      host = null;
      panel = input = cardArea = listStatus = resultStatus = submitButton = null;
      shopLookupStatus = resolvedShopKey = '';
      shopLookupSequence++;
      anonymousToggle = anonymousStatus = null;
      anonymousUserId = '';
      registrationSecret = '';
      credentialLoaded = false;
      verificationCode = '';
      verificationCodeView = verificationStatus = verificationIssueButton = verificationConfirmButton = null;
      currentName = '';
      currentRank = '';
      return;
    }
    if (host?.isConnected &&
        (currentRank !== rank || currentName !== user.name || anonymousUserId !== user.id)) {
      host.remove();
      host = null;
      panel = input = cardArea = listStatus = resultStatus = submitButton = null;
      shopLookupStatus = resolvedShopKey = '';
      shopLookupSequence++;
      anonymousToggle = anonymousStatus = null;
      anonymousUserId = '';
      registrationSecret = '';
      credentialLoaded = false;
      verificationCode = '';
      verificationCodeView = verificationStatus = verificationIssueButton = verificationConfirmButton = null;
    }
    if (!host?.isConnected) {
      currentName = user.name;
      currentRank = rank;
      buildPanel(user.id);
    }
  }

  new MutationObserver(refresh).observe(document.documentElement, {childList: true, subtree: true});
  window.addEventListener('popstate', refresh);
  setInterval(refresh, 2000);
  refresh();
})();
