(() => {
  const ui = globalThis.UIStrings || {
    assign:(el, value) => { el.textContent = value; return value; },
    attr:(el, key, value) => { el.setAttribute(key, value); return value; }
  };
  let groups = new Map(), shops = new Set(), registryReady = false, registryStale = false, ratingsReady = false;
  let item = null, shopBadge, galleryBox, totalLabel, totalValue, totalCount, totalLine, totalTheme, totalGiftMark, timer;
  const forms = new Map();
  const optimistic = new Map();
  const lastNonempty = new Map();
  const loadedIds = new Set(), pendingIds = new Set();
  const risingIds = new Set();
  let trendMark;
  const failedIds = new Map();
  const localVoteState = new Map();
  const autoDeleteAttempted = new Set();
  const ratingIdentityUserIdKey = 'ratingIdentityUserId';
  let ratingIdentityUserId = '';
  let lastHref = location.href;
  const visible = el => el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
  function giftLink() { return BoothPage.hasGiftLink(document, location.href, visible); }
  function purchasedRows() {
    return BoothPage.purchasedVariations(document, StarModel.validVariation, visible);
  }
  function element(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) ui.assign(el, text);
    return el;
  }
  function hasSavedVote(id, kind, variation, itemUrl) {
    if (!ratingIdentityUserId) return false;
    const identityUserId = ratingIdentityUserId;
    const key = StarModel.storageKey(id, kind, variation, identityUserId);
    if (!localVoteState.has(key)) {
      localVoteState.set(key, null);
      chrome.storage.local.get(key).then(saved => {
        if (ratingIdentityUserId !== identityUserId) return;
        const value = saved[key];
        localVoteState.set(key, Number.isInteger(value) && value >= 1 && value <= 5);
        if (localVoteState.get(key)) {
          deleteOwnVote(id, kind, variation, itemUrl);
          draw();
        }
      }).catch(() => localVoteState.set(key, false));
    }
    const hasVote = localVoteState.get(key) === true;
    if (hasVote) deleteOwnVote(id, kind, variation, itemUrl);
    return hasVote;
  }
  function deleteOwnVote(id, kind, variation, itemUrl) {
    const key = StarModel.storageKey(id, kind, variation, ratingIdentityUserId);
    if (autoDeleteAttempted.has(key)) return;
    autoDeleteAttempted.add(key);
    void (async () => {
      try {
        const reply = await chrome.runtime.sendMessage({type:'stars:delete',
          item:itemUrl, kind, variation, identityUserId:ratingIdentityUserId});
        if (!reply?.ok) return;
        localVoteState.set(key, false);
        if (Number.isInteger(reply.prev) && reply.prev > 0) {
          applyRemoval(id, kind, variation, reply.prev);
          draw();
        }
        await loadGroups(true);
      } catch {}
    })();
  }
  function makeForm(kind, variation, editable) {
    const formItem = item;
    const el = element('section', 'stars-panel');
    const header = element('div', 'stars-header');
    header.append(element('strong', '', kind === 'purchase' ? '購入の評価' : 'ギフトの評価'));
    const average = element('span', kind === 'gift' ? 'stars-average stars-gift-average' : 'stars-average');
    let giftValue, giftCount;
    if (kind === 'gift') {
      giftValue = element('span', 'stars-gift-value');
      giftCount = element('small', 'stars-gift-count');
      average.append(giftValue, giftCount);
      average.hidden = true;
    }
    header.append(average);
    if (!editable) {
      el.append(header);
      return {el, average, giftValue, giftCount, kind, variation, editable};
    }
    const controls = element('div', 'stars-controls');
    const status = element('div', 'stars-status');
    status.setAttribute('role', 'status');
    const form = {el, average, giftValue, giftCount, status, kind, variation, editable,
      selected:0, sent:0, ready:false, pending:false, buttons:[]};
    form.identityUserId = ratingIdentityUserId;
    function update() {
      form.buttons.forEach((b, i) => {
        ui.assign(b, i < form.selected ? '★' : '☆');
        b.setAttribute('aria-pressed', String(i + 1 === form.selected));
        b.disabled = !form.ready || !loadedIds.has(formItem) || form.pending;
      });
      form.ok.disabled = !form.ready || !loadedIds.has(formItem) || form.pending || !form.selected || form.selected === form.sent;
      if (form.cancel) {
        const hasRating = form.ready && StarModel.validStars(form.sent);
        form.cancel.hidden = !hasRating;
        form.cancel.disabled = !hasRating || !loadedIds.has(formItem) || form.pending;
      }
    }
    form.refreshControls = update;
    for (let n = 1; n <= 5; n++) {
      const button = element('button', 'stars-star', '☆');
      button.type = 'button';
      ui.attr(button, "aria-label", n + 'つ星を選択');
      button.addEventListener('click', () => { if (form.ready && !form.pending) { form.selected = n; update(); } });
      controls.append(button); form.buttons.push(button);
    }
    form.ok = element('button', 'stars-ok', 'OK'); form.ok.type = 'button';
    form.ok.addEventListener('click', async () => {
      if (!form.ready || form.pending || !form.selected || form.selected === form.sent ||
          (kind === 'gift' ? !giftLink() : !purchasedRows().has(variation))) return;
      const selected = form.selected;
      form.pending = true; ui.assign(status, '送信中…'); update();
      try {
        const reply = await chrome.runtime.sendMessage({type:'stars:submit',
          item:StarModel.ratingUrl(formItem, currentShop(), location.href), kind, variation, stars:selected,
          identityUserId:form.identityUserId});
        if (reply?.needsVerification) {
          ui.assign(status, '評価にはVRChatプロフィールで本人確認してください。');
          return;
        }
        if (!reply?.ok) throw new Error('Submission failed');
        form.sent = selected; ui.assign(status, '評価を反映しました');
        if (!reply.unchanged && Number.isInteger(reply.prev)) {
          applyVote(formItem, kind, variation, selected, reply.prev);
          draw();
        }
        await loadGroups(true);
      } catch { ui.assign(status, '送信できませんでした'); }
      finally { form.pending = false; update(); }
    });
    form.cancel = element('button', 'stars-cancel', '自分の評価を取り消す');
    form.cancel.type = 'button';
    form.cancel.hidden = true;
    form.cancel.addEventListener('click', async () => {
      if (!form.ready || !loadedIds.has(formItem) || form.pending || !form.sent) return;
      if (kind === 'gift' ? !giftLink() : !purchasedRows().has(variation)) return;
      const previous = form.sent;
      form.pending = true; ui.assign(status, '送信中…'); update();
      try {
        const reply = await chrome.runtime.sendMessage({type:'stars:delete',
          item:StarModel.ratingUrl(formItem, currentShop(), location.href), kind, variation, identityUserId:form.identityUserId});
        if (!reply?.ok) throw new Error('Could not cancel');
        applyRemoval(formItem, kind, variation, Number.isInteger(reply.prev) && reply.prev > 0 ? reply.prev : previous);
        form.sent = form.selected = 0;
        ui.assign(status, '評価を取り消しました');
        draw();
        await loadGroups(true);
      } catch { ui.assign(status, '送信できませんでした'); }
      finally { form.pending = false; update(); }
    });
    controls.append(form.ok, form.cancel); el.append(header, controls, status); update();
    const key = StarModel.storageKey(item, kind, variation, ratingIdentityUserId);
    form.storageKey = key;
    chrome.storage.local.get(key).then(saved => {
      if (Number.isInteger(saved[key]) && saved[key] >= 1 && saved[key] <= 5)
        form.selected = form.sent = saved[key];
    }).catch(() => {}).finally(() => { form.ready = true; update(); });
    return form;
  }
  function applyVote(id, kind, variation, stars, prev) {
    const keys = [StarModel.scope(id, kind, variation)];
    if (kind === 'purchase') keys.push(id + ':purchase');
    for (const key of keys) {
      const adjusted = StarModel.adjust(groups.get(key), stars, prev);
      if (!adjusted) continue;
      groups.set(key, adjusted);
      optimistic.set(key, {group:adjusted, expires:Date.now() + 900000});
    }
  }
  function applyRemoval(id, kind, variation, previous) {
    const keys = [StarModel.scope(id, kind, variation)];
    if (kind === 'purchase') keys.push(id + ':purchase');
    for (const key of keys) {
      const adjusted = StarModel.remove(groups.get(key), previous);
      if (adjusted) groups.set(key, adjusted);
      else groups.delete(key);
      optimistic.set(key, {group:adjusted, expires:Date.now() + 900000});
    }
  }
  function reconcile(data, ids) {
    const published = StarModel.index(data);
    if (ids) {
      const wanted = new Set(ids);
      const now = Date.now();
      const publishedIds = new Set();
      for (const key of published.keys()) {
        const id = key.split(':')[0];
        publishedIds.add(id); lastNonempty.set(id, now);
      }
      // A freshly published aggregate can lag behind a successful submission.
      // Keep the last visible result during that short interval.
      for (const [key, value] of groups) {
        const id = key.split(':')[0];
        if (wanted.has(id) && !publishedIds.has(id) &&
            now - (lastNonempty.get(id) || 0) < 900000) published.set(key, value);
      }
      for (const key of groups.keys()) if (wanted.has(key.split(':')[0])) groups.delete(key);
      for (const [key, value] of published) if (wanted.has(key.split(':')[0])) groups.set(key, value);
    }
    const next = ids ? groups : published;
    for (const [key, pending] of optimistic) {
      if (ids && !ids.includes(key.split(':')[0])) continue;
      const actual = next.get(key);
      if ((pending.group ? actual?.sum === pending.group.sum && actual?.count === pending.group.count : !actual) ||
          Date.now() >= pending.expires) optimistic.delete(key);
      else if (pending.group) next.set(key, pending.group);
      else next.delete(key);
    }
    groups = next;
  }
  function textIfChanged(el, value) { if (el.textContent !== value) ui.assign(el, value); }
  function removeCardBadge(badge) {
    if (!badge) return;
    if (badge.classList.contains('stars-card-total-badge'))
      badge.parentElement?.classList.remove('stars-card-image-host');
    badge.remove();
  }
  function placeCardBadge(card, total, markText = null) {
    removeCardBadge(card.querySelector('.stars-card-total-badge'));
    const favorite = BoothPage.cardFavoriteTarget(card);
    let badge = card.querySelector('.stars-card-rating');
    let mark = card.querySelector('.stars-gift-mark');
    if (!total) { badge?.remove(); mark?.remove(); return; }
    const ratingText = '★' + (total.sum / total.count).toFixed(1) + ' / ' + total.count + '件';
    if (!badge) {
      badge = element('span', 'stars-card-rating');
    }
    if (favorite) {
      if (badge.nextElementSibling !== favorite) favorite.before(badge);
    } else {
      // Some home cards omit the favorite control, especially when signed out.
      const footer = BoothPage.cardFooter(card);
      if (badge.parentElement !== footer) footer.append(badge);
    }
    textIfChanged(badge, ratingText);
    if (markText) {
      if (!mark) mark = element('span', 'stars-gift-mark');
      textIfChanged(mark, markText);
      if (badge.nextElementSibling !== mark) badge.after(mark);
    } else mark?.remove();
  }
  function trendBadge(parent, existing, show) {
    if (!show) { existing?.remove(); return null; }
    if (!existing?.isConnected) {
      existing = element('span', 'stars-trend-mark', '評価が急増');
      parent.append(existing);
    }
    return existing;
  }
  function placeGallery() {
    const {thumbnails, column, image} = BoothPage.galleryTargets(document);
    if (!thumbnails && !column && !image) return false;
    if (!galleryBox?.isConnected) {
      galleryBox = element('div', 'stars-gallery');
      totalLine = element('div', 'stars-total');
      totalTheme = null;
      totalGiftMark = null;
      totalLabel = element('strong', '', '総合評価');
      totalValue = element('span', 'stars-total-value');
      totalCount = element('small', 'stars-total-count');
      totalLine.append(totalLabel, totalValue, totalCount);
      galleryBox.append(totalLine);
    }
    if (thumbnails && galleryBox.previousElementSibling !== thumbnails) thumbnails.after(galleryBox);
    if (column && galleryBox.parentElement !== column) column.append(galleryBox);
    if (image && galleryBox.previousElementSibling !== image) image.after(galleryBox);
    const total = StarModel.total(groups, item);
    if (totalLine.hidden !== !ratingsReady) totalLine.hidden = !ratingsReady;
    textIfChanged(totalLabel, total ? '総合評価' : '評価待ち');
    const style = node => getComputedStyle(node);
    const theme = StarTheme.classify(StarTheme.background(galleryBox.parentElement, style));
    if (theme !== totalTheme) {
      totalTheme = theme;
      totalLine.setAttribute('data-stars-theme', theme);
    }
    const color = StarTheme.readableText(galleryBox.parentElement, style);
    if (totalLine.style.getPropertyValue('--stars-total-color') !== color)
      totalLine.style.setProperty('--stars-total-color', color);
    textIfChanged(totalValue, total ? (total.sum / total.count).toFixed(1) : '');
    textIfChanged(totalCount, total ? total.count + '件' : '');
    const markText = StarModel.giftLabel(groups, item);
    trendMark = trendBadge(totalLine, trendMark, !!total && risingIds.has(item));
    if (markText) {
      if (!totalGiftMark?.isConnected) {
        totalGiftMark = element('span', 'stars-gift-mark');
        totalLine.append(totalGiftMark);
      }
      textIfChanged(totalGiftMark, markText);
    } else { totalGiftMark?.remove(); totalGiftMark = null; }
    return true;
  }
  function placeShopBadge(registered) {
    if (registered === null) { shopBadge?.remove(); shopBadge = null; return; }
    const {image, column} = BoothPage.shopBadgeTargets(document);
    if (!image && !column) return;
    if (!shopBadge?.isConnected) shopBadge = element('div', 'stars-shop-badge');
    const badgeState = registered ? 'registered' : 'unregistered';
    if (shopBadge.getAttribute('data-state') !== badgeState) shopBadge.setAttribute('data-state', badgeState);
    textIfChanged(shopBadge, registered ? '登録済みショップの商品です' : '登録されていないショップです');
    if (image && shopBadge.parentElement !== image.parentElement) image.before(shopBadge);
    else if (image && shopBadge !== image.previousElementSibling) image.before(shopBadge);
    else if (column && column.firstElementChild !== shopBadge) column.prepend(shopBadge);
  }
  function currentShop() {
    return BoothRegistry.shopKey(location.href) ||
      BoothRegistry.shopKey(BoothPage.productShopLink(document)?.href || '');
  }
  function registrationStatus(shop) {
    if (!registryReady || !shop) return null;
    return shops.has(shop) ? true : registryStale ? null : false;
  }
  function draw() {
    lastHref = location.href;
    const current = StarModel.itemId(location.href);
    if (current !== item) {
      for (const f of forms.values()) f.el.remove();
      forms.clear(); localVoteState.clear(); autoDeleteAttempted.clear();
      galleryBox?.remove(); galleryBox = null; shopBadge?.remove(); shopBadge = null; item = current;
    }
    if (item) {
      const article = BoothPage.itemArticle(document);
      if (article) {
        const shop = currentShop();
        const registered = registrationStatus(shop);
        const ownerProduct = BoothPage.isOwnItem(document, visible);
        const itemUrl = StarModel.ratingUrl(item, shop, location.href);
        const targets = new Map();
        // An unavailable registry or an unresolved shop is unknown, not unregistered.
        // Keep public ratings available while withholding the registration badge.
        const variants = registered !== false
          ? BoothPage.variationRows(document, StarModel.validVariation, visible) : new Map();
        for (const [id, {row, owned}] of variants) {
          if (ownerProduct) {
            hasSavedVote(item, 'purchase', id, itemUrl);
            if (groups.has(StarModel.scope(item, 'purchase', id)))
              targets.set('purchase:' + id, {kind:'purchase', variation:id, row, editable:false});
          } else if (owned)
            targets.set('purchase:' + id, {kind:'purchase', variation:id, row, editable:owned});
        }
        const galleryReady = registered !== false && placeGallery();
        const hasGift = registered !== false && giftLink();
        if (registered === false) { galleryBox?.remove(); galleryBox = null; }
        const giftRated = groups.has(StarModel.scope(item, 'gift', null));
        if (ownerProduct) hasSavedVote(item, 'gift', null, itemUrl);
        if (galleryReady && (ownerProduct ? giftRated : hasGift || giftRated))
          targets.set('gift', {kind:'gift', variation:null, row:galleryBox, editable:!ownerProduct && hasGift});
        for (const [key, f] of forms) {
          if (!targets.has(key) || targets.get(key).editable !== f.editable) {
            f.el.remove(); forms.delete(key);
          }
        }
        for (const [key, t] of targets) {
          let f = forms.get(key);
          if (!f) { f = makeForm(t.kind, t.variation, t.editable); forms.set(key, f); }
          f.refreshControls?.();
          if (f.row !== t.row || !f.el.isConnected) { t.row.append(f.el); f.row = t.row; }
          // The panel itself is white for legibility. Sample its surrounding shop surface.
          const theme = StarTheme.classify(StarTheme.background(f.el.parentElement, node => getComputedStyle(node)));
          if (theme !== f.theme) {
            f.theme = theme;
            f.el.setAttribute('data-stars-theme', theme);
          }
          const ink = StarTheme.readableText(f.el.parentElement, node => getComputedStyle(node));
          if (f.el.style.getPropertyValue('--panel-ink') !== ink) {
            f.el.style.setProperty('--panel-ink', ink);
            f.el.style.setProperty('--panel-muted', ink);
          }
          const scope = StarModel.scope(item, t.kind, t.variation);
          const group = groups.get(scope);
          if (f.kind === 'gift') {
            if (f.average.hidden !== !group) f.average.hidden = !group;
            textIfChanged(f.giftValue, group ? (group.sum / group.count).toFixed(1) : '');
            textIfChanged(f.giftCount, group ? ' ' + group.count + '名' : '');
          } else {
            const purchase = StarModel.purchaseDisplay(groups, item, t.variation);
            const displayed = purchase?.group;
            if (f.average.hidden !== !displayed) f.average.hidden = !displayed;
            if (!f.valueNode) {
              f.valueNode = element('span', 'stars-average-value');
              f.countNode = element('small', 'stars-average-count');
              f.average.append(f.valueNode, f.countNode);
            }
            textIfChanged(f.valueNode, displayed ? (displayed.sum / displayed.count).toFixed(1) : '');
            textIfChanged(f.countNode, displayed ? ' ' + displayed.count + '名' : '');
          }
        }
      }
      // Badge placement does not depend on the rating article being detected.
      const shop = currentShop();
      placeShopBadge(registrationStatus(shop));
    }
    const home = BoothPage.isHomePage(location);
    if (!item && !home && !BoothPage.isListingPage(location)) return;
    const shopHome = home && BoothPage.isShopHomePage(location);
    if (shopHome) {
      for (const badge of document.querySelectorAll('.stars-card-rating, .stars-card-summary, .stars-card-total-badge, .stars-gift-mark, .stars-gift-heavy'))
        badge.remove();
      for (const badge of document.querySelectorAll('.stars-trend-mark')) badge.remove();
      return;
    }
    const cards = home ? BoothPage.shopHomeCards(document) : BoothPage.ratedItemCards(document);
    const needed = new Set(item ? [item] : []);
    for (const card of cards) {
      const id = BoothPage.productId(card, location.href);
      let label = Array.from(card.children).find(el => el.classList.contains('stars-card-summary'));
      if (!id) {
        label?.remove();
        removeCardBadge(card.querySelector('.stars-card-total-badge'));
        card.querySelector('.stars-card-rating')?.remove();
        card.querySelector('.stars-gift-mark')?.remove();
        card.querySelector('.stars-trend-mark')?.remove();
        continue;
      }
      label?.remove();
      if (!inViewport(card)) continue;
      needed.add(id);
      const mark = StarModel.giftLabel(groups, id);
      placeCardBadge(card, StarModel.total(groups, id),
        mark === 'ギフト評価のみ' || (home && !shopHome) ? mark : null);
      const rating = card.querySelector('.stars-card-rating');
      const oldTrend = card.querySelector('.stars-trend-mark');
      if (rating && risingIds.has(id)) {
        if (!oldTrend) {
          const label = element('span', 'stars-trend-mark', '評価が急増');
          rating.after(label);
        }
      } else oldTrend?.remove();
    }
    queueRatings([...needed]);
  }
  function inViewport(card) {
    if (!card.getBoundingClientRect) return true;
    const rect = card.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= globalThis.innerHeight;
  }
  function queueRatings(ids) {
    const missing = ids.filter(id => !loadedIds.has(id) && !pendingIds.has(id) &&
      Date.now() - (failedIds.get(id) || 0) > 60000);
    for (let i = 0; i < missing.length; i += 100) void loadGroups(false, missing.slice(i, i + 100));
  }
  async function loadGroups(fresh = false, ids = item ? [item] : []) {
    if (!ids.length) return;
    ids.forEach(id => pendingIds.add(id));
    try {
      const reply = await chrome.runtime.sendMessage({type:'stars:load', fresh, ids});
      if (reply?.ok) {
        for (const id of ids) risingIds.delete(id);
        for (const id of reply.rising || []) if (ids.includes(id)) risingIds.add(id);
        reconcile(reply.data, ids); ratingsReady = true;
        ids.forEach(id => { loadedIds.add(id); failedIds.delete(id); });
      } else ids.forEach(id => failedIds.set(id, Date.now()));
    } catch { ids.forEach(id => failedIds.set(id, Date.now())); }
    finally { ids.forEach(id => pendingIds.delete(id)); }
    if (ids.every(id => loadedIds.has(id))) draw();
  }
  let registryLoading = null;
  async function loadRegistry() {
    if (registryLoading) return registryLoading;
    registryLoading = (async () => {
    try {
      let state = await chrome.runtime.sendMessage({type:'state'});
      // Highlight mode can return an expired cache without refreshing it.
      if (!state?.ok || state.registryCurrent === false) {
        const refreshed = await chrome.runtime.sendMessage({type:'registry:badge'}).catch(() => null);
        if (refreshed?.ok) state = refreshed;
      }
      registryReady = !!state?.ok && Array.isArray(state.shops);
      registryStale = state?.registryCurrent === false;
      shops = new Set(registryReady ? state.shops.map(s =>
        BoothRegistry.shopKey(s.shopUrl || '') ||
        BoothRegistry.shopKey(BoothRegistry.shopUrl(String(s.key || '').toLowerCase()))).filter(Boolean) : []);
    } catch { registryReady = false; shops = new Set(); }
    draw();
    })().finally(() => { registryLoading = null; });
    return registryLoading;
  }
  async function start() {
    draw();
    await loadRegistry();
    draw();
  }
  function setRatingIdentity(value) {
    const next = typeof value === 'string' && /^usr_[a-z0-9_-]{1,64}$/i.test(value) ? value : '';
    if (next === ratingIdentityUserId) return;
    ratingIdentityUserId = next;
    for (const form of forms.values()) form.el.remove();
    forms.clear();
    localVoteState.clear();
    autoDeleteAttempted.clear();
    draw();
  }
  chrome.storage.local.get(ratingIdentityUserIdKey).then(saved =>
    setRatingIdentity(saved[ratingIdentityUserIdKey])).catch(() => {});
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (ratingIdentityUserIdKey in changes)
      setRatingIdentity(changes[ratingIdentityUserIdKey].newValue);
    const ids = new Set();
    for (const [key, change] of Object.entries(changes)) {
      for (const form of forms.values()) {
        if (form.storageKey !== key || form.pending) continue;
        form.sent = StarModel.validStars(change.newValue) ? change.newValue : 0;
        form.selected = form.sent;
        form.refreshControls?.();
      }
      const purchase = /^stars:v[34]:.*?:(\d+):(\d+):purchase$/.exec(key);
      const gift = /^stars:v[34]:.*?:(\d+):gift$/.exec(key);
      const match = purchase || gift;
      if (!match || !loadedIds.has(match[1])) continue;
      const id = match[1], kind = purchase ? 'purchase' : 'gift', variation = purchase ? match[2] : null;
      ids.add(id);
      const form = forms.get(purchase ? 'purchase:' + variation : 'gift');
      if (id !== item || form?.pending) continue;
      const before = Number.isInteger(change.oldValue) ? change.oldValue : 0;
      const after = Number.isInteger(change.newValue) ? change.newValue : 0;
      if (after >= 1 && after <= 5 && before !== after) applyVote(id, kind, variation, after, before);
      else if (!after && before >= 1 && before <= 5) applyRemoval(id, kind, variation, before);
    }
    if (ids.size) { draw(); void loadGroups(true, [...ids]); }
  });
  new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(draw, 180); })
    .observe(document.documentElement, {childList:true, subtree:true, attributes:true,
      attributeFilter:['class', 'style', 'hidden', 'href', 'data-product-id', 'data-item-id', 'id']});
  // History API navigation can change the URL without a DOM mutation.
  const checkNavigation = () => { if (location.href !== lastHref) draw(); };
  globalThis.addEventListener?.('popstate', checkNavigation);
  globalThis.addEventListener?.('pageshow', checkNavigation);
  globalThis.addEventListener?.('resize', draw);
  globalThis.addEventListener?.('scroll', () => { clearTimeout(timer); timer = setTimeout(draw, 100); }, true);
  globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', draw);
  globalThis.navigation?.addEventListener('currententrychange', checkNavigation);
  setInterval(checkNavigation, 250);
  setInterval(() => { loadedIds.clear(); void loadRegistry(); draw(); }, 300000);
  void start();
})();
