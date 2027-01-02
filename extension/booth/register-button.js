// BOOTH側の「このショップを登録」ボタン（ショップホームの右下パネルだけ）
globalThis.ShopRegisterButton ||= (() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; }
  };
  Object.assign(globalThis.EnglishStrings || {}, {
    'このショップを登録':'Register this shop', '登録中…':'Registering…', '登録済みです':'Registered',
    '未登録ショップ':'Unregistered shop',
    'VRChatプロフィールで連携してください。':'Link your account from your VRChat profile.',
    'VRChatを開く':'Open VRChat',
    '合言葉が無効です。VRChatプロフィールで本人確認をやり直してください。':'Your verification key is invalid. Verify again on your VRChat profile.',
    'このアカウントは登録できません。':'This account cannot register.',
    '登録できませんでした。時間をおいてもう一度お試しください。':'Registration failed. Please try again later.',
    '通信できませんでした。時間をおいてもう一度お試しください。':'Could not connect. Please try again later.',
    'VRCの名前を確認できません。自分のVRChatプロフィールを一度開いてから、もう一度押してください。':'Open your own VRChat profile once, then try again.',
  });
  Object.assign(globalThis.KoreanStrings || {}, {
    'このショップを登録':'이 샵 등록', '登録中…':'등록 중…', '登録済みです':'등록되었습니다',
    '未登録ショップ':'미등록 샵',
    'VRChatプロフィールで連携してください。':'VRChat 프로필에서 계정을 연동해 주세요.',
    'VRChatを開く':'VRChat 열기',
    '合言葉が無効です。VRChatプロフィールで本人確認をやり直してください。':'인증 키가 유효하지 않습니다. VRChat 프로필에서 다시 본인 확인해 주세요.',
    'このアカウントは登録できません。':'이 계정은 등록할 수 없습니다.',
    '登録できませんでした。時間をおいてもう一度お試しください。':'등록하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    '通信できませんでした。時間をおいてもう一度お試しください。':'연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    'VRCの名前を確認できません。自分のVRChatプロフィールを一度開いてから、もう一度押してください。':'본인의 VRChat 프로필을 한 번 연 후 다시 눌러 주세요.',
  });

  async function request(type, shopKey) {
    try { return await chrome.runtime.sendMessage({type:'boothRegister:' + type, shopKey}); }
    catch { return null; }
  }

  function create(shopKey, onRegistered) {
    const host = document.createElement('span');
    host.setAttribute('data-vbs-register', shopKey);
    host.style.cssText = 'display:inline-block;vertical-align:middle;margin:4px 0 4px 8px;max-width:100%';
    const shadow = host.attachShadow({mode:'open'});
    const style = document.createElement('style');
    style.textContent = `
      button{padding:7px 14px;border:1px solid #2563eb;border-radius:999px;background:#2563eb;color:#fff;font:600 13px/1.4 system-ui,sans-serif;cursor:pointer}
      button:disabled{opacity:.6;cursor:wait}
      [hidden]{display:none!important}
      .done{color:#15803d;font:700 13px/1.4 system-ui,sans-serif}
      .message{display:block;max-width:240px;margin-top:4px;color:#b91c1c;font:12px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
      a{display:block;color:#145cb6}
    `;
    const button = document.createElement('button');
    button.type = 'button';
    button.hidden = true;
    ui.assign(button, 'このショップを登録');
    const done = document.createElement('span');
    done.className = 'done';
    done.hidden = true;
    ui.assign(done, '登録済みです');
    const message = document.createElement('span');
    message.className = 'message';
    message.setAttribute('role', 'status');
    const text = document.createElement('span');
    const link = document.createElement('a');
    link.href = 'https://vrchat.com/home';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.hidden = true;
    ui.assign(link, 'VRChatを開く');
    message.append(text, link);
    shadow.append(style, button, done, message);

    let busy = false;
    function show(registered) {
      button.hidden = registered;
      done.hidden = !registered;
      if (registered) { ui.assign(text, ''); link.hidden = true; }
    }
    async function refresh() {
      const state = await request('status', shopKey);
      if (!busy) show(!!state?.registered);
    }
    button.addEventListener('click', async event => {
      // ページ側のスクリプトによる自動クリックでは登録しない
      if (!event.isTrusted || busy) return;
      busy = true;
      button.disabled = true;
      ui.assign(button, '登録中…');
      ui.assign(text, '');
      link.hidden = true;
      const result = await request('submit', shopKey);
      busy = false;
      button.disabled = false;
      ui.assign(button, 'このショップを登録');
      if (result?.ok) {
        show(true);
        if (host.isConnected) onRegistered?.();
      } else if (result?.linked === false) {
        ui.assign(text, 'VRChatプロフィールで連携してください。');
        link.hidden = false;
      } else {
        ui.assign(text, result?.error || '登録できませんでした。時間をおいてもう一度お試しください。');
      }
    });
    refresh();
    return {host, refresh};
  }

  // 連携や匿名設定が別のタブで変わったら表示を更新する
  const buttons = new Set();
  function track(button) { buttons.add(button); return button; }
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !Object.keys(changes).some(key =>
      /^(?:ratingIdentityUserId$|registrationSecret:|boothRegistered:|registryCache$)/.test(key))) return;
    for (const button of buttons) {
      if (button.host.isConnected) button.refresh();
      else buttons.delete(button);
    }
  });

  // ---- ショップホーム（content-shop.js から呼ぶ） ----
  async function shopState(key, state) {
    if (!state?.ok) {
      try { state = await chrome.runtime.sendMessage({type:'registry:badge'}); } catch { return null; }
      if (!state?.ok) return null;
    }
    const shop = state.shops.find(item => item.key === key) ||
      {key, shopName:key, thumbnailUrl:'', registeredBy:[]};
    const me = (await request('status', key))?.me;
    // 公開一覧の反映前でも、登録した本人の画面では人数と名前を増やす
    return !me || shop.registeredBy.some(person => person.id === me.id)
      ? shop : {...shop, registeredBy:[...shop.registeredBy, me]};
  }

  function addToPanel(panel, key, onRegistered) {
    const button = track(create(key, onRegistered));
    button.host.style.cssText = 'display:block;margin-top:10px;text-align:center';
    panel.append(button.host);
  }

  return {shopState, addToPanel};
})();
