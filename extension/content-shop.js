(() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; },
    attr:(el, key, value) => { el.setAttribute(key, value); return value; }
  };
  const key = BoothRegistry.shopKey(location.href);
  if (!key || !BoothPage.isShopHome(location)) return;
  let host;
  async function show() {
    let state;
    try { state = await chrome.runtime.sendMessage({type: 'state'}); } catch { return; }
    const shop = await ShopRegisterButton.shopState(key, state);
    if (!shop || !document.body) return;
    host?.remove();
    host = document.createElement('div');
    const shadow = host.attachShadow({mode: 'open'});
    const style = document.createElement('style');
    ui.assign(style, `
      :host{position:fixed;right:16px;bottom:16px;z-index:2147483646;font:14px/1.5 system-ui,sans-serif;color:#303036}
      .panel{box-sizing:border-box;width:min(248px,calc(100vw - 32px));padding:14px 16px;background:#fff;border:1px solid #e9e6ef;border-radius:14px;box-shadow:0 3px 16px #0002}
      .heading{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .title{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:14px}
      .close{flex:none;padding:0;border:0;background:transparent;color:#a7a7ad;cursor:pointer;font:20px/1 system-ui,sans-serif}
      .count{margin-top:4px;color:#92929a;font-size:12px}
      .divider{height:1px;margin:8px 0;background:#eeeaf4}
      .registrants{max-height:108px;overflow-y:auto;overscroll-behavior:contain;list-style:none;margin:0;padding:0 7px 0 0;scrollbar-width:auto;scrollbar-color:#c8c8cf transparent}
      .registrants::-webkit-scrollbar{width:8px}
      .registrants::-webkit-scrollbar-track{background:transparent}
      .registrants::-webkit-scrollbar-thumb{background:#c8c8cf;border-radius:8px}
      .registrant{box-sizing:border-box;display:flex;align-items:center;gap:9px;height:36px}
      .icon{width:27px;height:27px;flex:none;border-radius:50%;background:#bfdbd0}
      .registrant a{overflow:hidden;color:inherit;font-weight:600;text-decoration:none;text-overflow:ellipsis;white-space:nowrap}
      .registrant a:hover{color:#145cb6}
      .anonymous{display:flex;align-items:center;gap:9px;color:#92929a}
      .anonymous .icon{background:#e6e6ec}
    `);
    const panel = document.createElement('section');
    panel.className = 'panel';
    ui.attr(panel, "aria-label", shop.registeredBy.length ? '登録済みショップ' : '未登録ショップ');
    const heading = document.createElement('div');
    heading.className = 'heading';
    const shopImage = ShopImages.create(40, shop.thumbnailUrl);
    const title = document.createElement('strong');
    title.className = 'title';
    ui.assign(title, shop.registeredBy.length ? '登録済みショップ' : '未登録ショップ');
    const close = document.createElement('button');
    close.className = 'close';
    ui.assign(close, '×');
    ui.attr(close, "aria-label", '閉じる');
    close.onclick = () => host.remove();
    heading.append(shopImage, title, close);
    const count = document.createElement('div');
    count.className = 'count';
    ui.assign(count, '登録者 ' + shop.registeredBy.length + ' 人');
    const divider = document.createElement('div');
    divider.className = 'divider';
    divider.setAttribute('role', 'separator');
    const list = document.createElement('ul');
    list.className = 'registrants';
    const anonymousCount = shop.registeredBy.filter(person => person.anonymous === true).length;
    const registrants = PagedList.create(list, person => {
      const li = document.createElement('li');
      li.className = 'registrant';
      const icon = document.createElement('span');
      icon.className = 'icon';
      icon.setAttribute('aria-hidden', 'true');
      const link = document.createElement('a');
      link.textContent = person.name;
      link.href = BoothRegistry.vrLink(person);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      li.append(icon, link);
      return li;
    }, 36, 108);
    registrants.reset(shop.registeredBy.filter(person => person.anonymous !== true));
    panel.append(heading, count, divider, list);
    if (anonymousCount) {
      const anonymousDivider = document.createElement('div');
      anonymousDivider.className = 'divider';
      anonymousDivider.setAttribute('role', 'separator');
      const anonymous = document.createElement('div');
      anonymous.className = 'anonymous';
      const icon = document.createElement('span');
      icon.className = 'icon';
      icon.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      ui.assign(label, '匿名 ' + anonymousCount + '名');
      anonymous.append(icon, label);
      panel.append(anonymousDivider, anonymous);
    }
    ShopRegisterButton.addToPanel(panel, key, show);
    shadow.append(style, panel);
    document.body.append(host);
  }
  show();
})();
