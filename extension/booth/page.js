globalThis.BoothPage ||= (() => {
  const selectors = Object.freeze({
    itemCard: 'li.item-card',
    itemCards: 'li.item-card, .item-card[data-product-id]',
    ratedItemCards: 'li.item-card, .item-card[data-product-id]',
    productId: '.item-card__wrap',
    shopNameLinks: 'a.item-card__shop-name-anchor[href]',
    shopNames: '.item-card__shop-name-anchor, .item-card__shop-name',
    nextPage: 'a[rel="next"][href]',
    giftLinks: 'a[href]',
    giftExcluded: '.stars-panel, .item-card, [class*="description"], [class*="recommend"]',
    ownerActions: 'button',
    variationRows: '#variations .variation-item',
    variationIdInput: 'input[name="cart_item[variation_id]"]',
    variationIdAttribute: '[data-product-variant]',
    purchasedLabels: 'span, div, small, strong, em, p',
    productArticle: '.market-item-detail-article',
    productArticleFallback: '.item-info-detail',
    galleryThumbnails: '.market-item-detail-article .primary-image-thumbnails',
    productColumn: '.market-item-detail-article .l-col-3of5',
    productImage: '.market-item-detail-article .primary-image-area',
    productShopLink: 'a[data-product-list*="shop_index"][href]',
    shopIconLink: 'shop-global-nav__avatar-image-container',
    shopIcon: 'avatar-image',
    shopNickname: 'home-link-container__nickname',
  });

  function isBoothDomain(location) {
    return location.hostname === 'booth.pm' ||
      !!BoothRegistry.shopKey('https://' + location.hostname + '/');
  }

  function isShopHome(location) {
    return !!BoothRegistry.shopKey('https://' + location.hostname + '/') && location.pathname === '/';
  }
  function isHomePage(location) {
    return isBoothDomain(location) && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(location.pathname);
  }
  function isShopHomePage(location) {
    return isHomePage(location) && location.hostname !== 'booth.pm';
  }

  function isListingPage(location) {
    return location.hostname === 'booth.pm' &&
      /^\/(?:(?:[a-z]{2}(?:-[a-z]{2})?)\/)?(?:search(?:\/|$)|browse(?:\/|$)|items\/?$)/i.test(location.pathname);
  }

  function isSearchPage(location) {
    return location.hostname === 'booth.pm' &&
      /^\/(?:(?:[a-z]{2}(?:-[a-z]{2})?)\/)?search(?:\/|$)/i.test(location.pathname);
  }

  function isSearchUrl(value) {
    try {
      const url = new URL(value);
      return isSearchPage(url);
    } catch { return false; }
  }

  function itemCards(document, includeCardsWithData = false) {
    return Array.from(document.querySelectorAll(
      includeCardsWithData ? selectors.itemCards : selectors.itemCard
    ));
  }

  function firstItemCard(document) {
    return document.querySelector(selectors.itemCard);
  }

  function productId(card, base = globalThis.location?.href) {
    for (const value of [card.getAttribute('data-product-id'), card.getAttribute('data-item-id'),
      card.id, card.querySelector(selectors.productId)?.id]) {
      const id = typeof value === 'string' && /^(?:item_)?(\d+)$/.exec(value);
      if (id) return id[1];
    }
    const ids = new Set();
    for (const link of card.querySelectorAll('a[href*="/items/"]')) {
      try {
        const id = itemId(new URL(link.getAttribute('href'), base).href);
        if (id) ids.add(id);
      } catch {}
    }
    return ids.size === 1 ? ids.values().next().value : null;
  }

  function shopHomeCards(document) {
    const cards = new Set(document.querySelectorAll(selectors.ratedItemCards));
    for (const link of document.querySelectorAll('a[href*="/items/"]')) {
      const card = link.closest('li.item-card, .item-card') ||
        link.closest('li, article, [data-product-id]');
      if (card) cards.add(card);
    }
    return [...cards];
  }

  function cardFavoriteTarget(card) {
    const named = card.querySelector('.item-card__favorite, .item-card__favorites, .item-card__like, .item-card__likes') ||
      card.querySelector('.item-card__favorite-button, .item-card__like-button, button[aria-label*="スキ"], a[aria-label*="スキ"], button[aria-label*="お気に入り"], a[aria-label*="お気に入り"], button[title*="スキ"], button[aria-label*="favorite" i], a[aria-label*="favorite" i], button[title*="favorite" i]');
    if (named) return named.matches?.('button, a, [role="button"]') ? named :
      named.querySelector?.('button, a, [role="button"]') || named;
    const heart = card.querySelector('[class*="suki"], [class*="favorite-count"], [class*="like-count"], [class*="heart"], svg[data-icon="heart"], svg use[href*="heart"]');
    if (heart) return heart.closest('button, a, [role="button"]') || heart.closest('svg')?.parentElement || heart;
    const control = Array.from(card.querySelectorAll('button, a, [role="button"]')).find(control => {
      const label = [control.getAttribute('aria-label'), control.getAttribute('title'), control.textContent]
        .filter(Boolean).join(' ');
      return /スキ|お気に入り|♥|♡|favorite|favourite/i.test(label) ||
        !!control.querySelector('svg[data-icon="heart"], .fa-heart');
    });
    if (control) return control;
    return Array.from(card.querySelectorAll('span, i')).find(node =>
      /^[♥♡](?:\s*\d+)?$/.test((node.textContent || '').trim())) || null;
  }

  function cardFooter(card) {
    return card.querySelector('.item-card__footer, .item-card__meta, .item-card__details, .item-card__info') || card;
  }


  function shopCandidates(card, base) {
    const shopLinks = Array.from(card.querySelectorAll(selectors.shopNameLinks));
    const links = shopLinks.length ? shopLinks : Array.from(card.querySelectorAll('a[href]'));
    const keys = new Set(links.map(link => {
      try {
        const href = typeof link.getAttribute === 'function' ? link.getAttribute('href') || link.href : link.href;
        return BoothRegistry.shopKey(new URL(href, base).href);
      }
      catch { return null; }
    }).filter(Boolean));
    const names = Array.from(card.querySelectorAll(selectors.shopNames))
      .map(element => (element.textContent || '').trim()).filter(Boolean);
    return {keys, names};
  }

  function cardShopKey(card, base) {
    const keys = shopCandidates(card, base).keys;
    return keys.size === 1 ? keys.values().next().value : null;
  }

  function readPackListing(html, base, shopKeys) {
    const document = new DOMParser().parseFromString(html, 'text/html');
    const first = firstItemCard(document);
    if (!first) throw new Error('商品一覧を取得できませんでした');
    const allowed = new Set(shopKeys);
    const cards = [];
    for (const card of first.parentElement.children) {
      if (!card.matches(selectors.itemCard)) continue;
      const id = productId(card);
      const key = cardShopKey(card, base);
      if (id && key && allowed.has(key)) cards.push({id, key, element: card});
    }
    const next = document.querySelector(selectors.nextPage)?.getAttribute('href') || null;
    return {cards, next};
  }

  function hasGiftLink(document, base, isVisible) {
    return Array.from(document.querySelectorAll(selectors.giftLinks)).some(link => {
      if (link.closest(selectors.giftExcluded) || !isVisible(link)) return false;
      try {
        const url = new URL(link.getAttribute('href'), base);
        const label = link.textContent.trim().replace(/\s+/g, ' ');
        return (label === 'ギフト受け取り画面へ' || /^(?:view|open|go to|see).*gift/i.test(label)) &&
          url.protocol === 'https:' && url.hostname === 'booth.pm' && !url.port &&
          !url.username && !url.password &&
          /^\/gifts\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i.test(url.pathname);
      } catch { return false; }
    });
  }

  function isOwnItem(document, isVisible) {
    const ownerLabels = new Set(['ギフトを発行', 'この商品を編集', 'Issue a gift', 'Edit this item', 'Edit item']);
    return Array.from(document.querySelectorAll(selectors.ownerActions)).some(action => {
      if (action.tagName !== 'BUTTON' || !isVisible(action)) return false;
      const labels = [
        action.getAttribute('aria-label'),
        action.getAttribute('title'),
        action.innerText,
        action.textContent,
      ].filter(Boolean).map(value => value.trim().replace(/\s+/g, ' '));
      return labels.some(label => ownerLabels.has(label));
    });
  }

  function variationRows(document, validVariation, isVisible) {
    const rows = new Map();
    for (const row of document.querySelectorAll(selectors.variationRows)) {
      const id = row.querySelector(selectors.variationIdInput)?.value ||
        row.querySelector(selectors.variationIdAttribute)?.getAttribute('data-product-variant');
      if (!validVariation(id) || rows.has(id)) continue;
      const owned = Array.from(row.querySelectorAll(selectors.purchasedLabels)).some(element =>
        !element.closest('.stars-panel') &&
        /^(?:購入済み|Purchased|Already purchased)$/i.test(element.textContent.trim()) && isVisible(element));
      rows.set(id, {row, owned});
    }
    return rows;
  }
  function purchasedVariations(document, validVariation, isVisible) {
    return new Map(Array.from(variationRows(document, validVariation, isVisible))
      .filter(([, value]) => value.owned).map(([id, value]) => [id, value.row]));
  }

  function itemArticle(document) {
    return document.querySelector(selectors.productArticle) ||
      document.querySelector(selectors.productArticleFallback) ||
      document.querySelector(selectors.galleryThumbnails) ||
      document.querySelector(selectors.productImage) ||
      document.querySelector(selectors.variationRows);
  }

  function galleryTargets(document) {
    const thumbnails = document.querySelector(selectors.galleryThumbnails) ||
      document.querySelector('.primary-image-thumbnails');
    const column = thumbnails ? null : document.querySelector(selectors.productColumn);
    return {
      thumbnails, column,
      image: thumbnails || column ? null : document.querySelector(selectors.productImage) ||
        document.querySelector('.primary-image-area'),
    };
  }

  function shopBadgeTargets(document) {
    const image = document.querySelector(selectors.productImage) ||
      document.querySelector('.primary-image-area') ||
      document.querySelector('.primary-image-thumbnails');
    return {
      image,
      column: image ? null : document.querySelector(selectors.productColumn) ||
        document.querySelector('.market-item-detail-article .l-col-3of5'),
    };
  }

  function productShopLink(document) {
    // Prefer the product's own shop link over links in recommendations.
    return document.querySelector('a[data-product-list*="market_item_detail"][data-product-list*="shop_index"][href]') ||
      Array.from(document.querySelectorAll(selectors.productShopLink))
        .find(link => !link.closest('.item-card, .item-card__shop-name-anchor, [class*="recommend"]')) || null;
  }

  function productShopUrl(html, base) {
    if (typeof html !== 'string' || !BoothRegistry.itemId(base)) return '';
    for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
      const attrs = attributes(match[0]);
      const source = attrs['data-product-list'] || '';
      if (!source.includes('market_item_detail') || !source.includes('shop_index') || !attrs.href) continue;
      try {
        const key = BoothRegistry.shopKey(new URL(attrs.href, base).href);
        if (key) return BoothRegistry.shopUrl(key);
      } catch {}
    }
    return '';
  }

  function accentTargets(document) {
    return {
      prices: Array.from(document.querySelectorAll(
        '.market-item-detail-article .price, .market-item-detail-article .item-price, #variations .price, .item-price')),
      buttons: Array.from(document.querySelectorAll('button, input[type="submit"]'))
    };
  }

  function ratedItemCards(document) {
    return Array.from(document.querySelectorAll(selectors.ratedItemCards));
  }

  function decodeEntities(value) {
    const named = {amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' '};
    return value.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (all, entity) => {
      if (entity[0] !== '#') return named[entity.toLowerCase()] || all;
      const code = entity[1].toLowerCase() === 'x'
        ? parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
  }

  function attributes(tag) {
    const result = {};
    for (const match of tag.matchAll(/([^\s=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      result[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4]);
    }
    return result;
  }

  function shopNickname(html) {
    for (const match of html.matchAll(/<div\b[^>]*>/gi)) {
      if (!(attributes(match[0]).class || '').split(/\s+/).includes(selectors.shopNickname)) continue;
      const start = match.index + match[0].length;
      const end = html.indexOf('</div', start);
      if (end < 0) continue;
      const link = /<a\b[^>]*>([\s\S]*?)<\/a\s*>/i.exec(html.slice(start, end));
      if (link) {
        const name = decodeEntities(link[1].replace(/<[^>]*>/g, '')).trim();
        if (name) return name;
      }
    }
    return '';
  }

  function shopIcon(html, base) {
    for (const anchor of html.matchAll(/<a\b[^>]*>/gi)) {
      if (!(attributes(anchor[0]).class || '').split(/\s+/).includes(selectors.shopIconLink)) continue;
      const start = anchor.index + anchor[0].length;
      const end = html.indexOf('</a', start);
      if (end < 0) continue;
      const contents = html.slice(start, end);
      for (const div of contents.matchAll(/<div\b[^>]*>/gi)) {
        if (!(attributes(div[0]).class || '').split(/\s+/).includes(selectors.shopIcon)) continue;
        const style = attributes(div[0]).style || '';
        const background = /background-image\s*:\s*url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i.exec(style);
        const value = (background?.[1] ?? background?.[2] ?? background?.[3] ?? '').trim();
        if (!value) continue;
        try {
          const url = new URL(value, base);
          if (url.protocol === 'https:' && url.hostname === 'booth.pximg.net' &&
              !url.username && !url.password && !url.port) return url.href;
        } catch {}
      }
    }
    return '';
  }

  function shopMetadata(html, base) {
    const values = {};
    for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
      const attrs = attributes(tag);
      const property = (attrs.property || attrs.name || '').toLowerCase();
      if (property === 'og:title' && attrs.content && !values[property]) {
        values[property] = attrs.content;
      }
    }
    const title = (values['og:title'] || '').replace(/\s*[-|｜]\s*BOOTH\s*$/i, '').trim();
    return {title: shopNickname(html) || title, image: shopIcon(html, base)};
  }

  function itemId(value) {
    return BoothRegistry.itemId(value);
  }

  return {
    isBoothDomain, isShopHome, isHomePage, isShopHomePage, isListingPage, isSearchPage, isSearchUrl,
    itemCards, firstItemCard, productId, shopHomeCards,
    cardFavoriteTarget, cardFooter, shopCandidates, cardShopKey, readPackListing,
    hasGiftLink, isOwnItem, variationRows, purchasedVariations, itemArticle, galleryTargets, shopBadgeTargets,
    productShopLink, productShopUrl, accentTargets, ratedItemCards, shopMetadata, itemId,
  };
})();
