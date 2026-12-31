(function(root) {
  const phrases = [
    /vrchatでの?動作(?:は|を)?確認してい?ません/,
    /vrchatでの?動作(?:は|を)?確認しておりません/,
    /vrchat実機(?:では|の)?未確認/,
    /vrchat(?:の)?実機(?:では|の)?未確認/,
    /(?:市販)?アバター(?:個別)?での動作(?:は)?未確認/,
    /(?:市販)?アバター(?:個別)?での動作(?:は)?確認してい?ません/,
    /(?:vrchatへの)?アップロード(?:は)?未確認/,
    /(?:vrchatへの)?アップロード(?:は)?確認してい?ません/,
    /オンラインアップロード(?:は)?(?:検証範囲外|確認してい?ません|未確認)/,
    /実機(?:では)?確認してい?ません/,
    /liltoonでの見え方(?:は)?未確認/,
    /liltoonでの見え方(?:は)?確認してい?ません/,
    /quest(?:android)?(?:での)?動作(?:は)?未確認/,
    /quest(?:android)?(?:での)?動作(?:は)?確認してい?ません/,
    /quest(?:android)?(?:について)?(?:は)?確認してい?ません/,
    /アップロード(?:できるか|できることを|可能か)(?:は)?保証(?:しません|できません)/,
    /アップロードできるか保証できません/,
    /正常に動作する(?:か|ことを)?保証(?:しません|できません)/,
    /正常な動作(?:は|を)?保証(?:しません|できません)/,
    /使用(?:できるか(?:は)?|可能か(?:は)?)(?:分かりません|わかりません|不明です)/,
    /テスト(?:は)?(?:して|行って)(?:い?ません|おりません)/,
    /clientsim(?:(?:の|での))?確認まで/,
    /client(?:sim)?(?:での)?確認まで/,
    /未テスト/
  ];
  function normalize(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
      .replace(/[\p{P}\p{S}\s\u200b-\u200d\ufeff]/gu, '');
  }
  function hasWarning(descriptionText) {
    const sentences = String(descriptionText || '').split(/[。.!！？?\r\n]+/u);
    return sentences.some(sentence => {
      const text = normalize(sentence)
        .replace(/わかりませんでした/g, '分かりませんでした')
        .replace(/わかりません/g, '分かりません');
      if (/動作未検証/.test(text) && /vrchat|アップロード|実機/.test(text)) return true;
      return phrases.some(pattern => pattern.test(text));
    });
  }
  function isProductPage(value) {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      return url.protocol === 'https:' &&
        (host === 'booth.pm' ||
          (/^[a-z0-9][a-z0-9-]*\.booth\.pm$/.test(host) &&
            !['accounts','account','www','api','static','assets'].includes(host.split('.')[0]))) &&
        /\/items\/\d+(?:\/|$)/i.test(url.pathname);
    } catch { return false; }
  }
  const descriptionSelector = [
    '.main-info-column .js-market-item-detail-description',
    '.js-market-item-detail-description.description',
    '.js-market-item-detail-description',
    '.shop__text p',
    '#items .js-market-item-detail-description',
    '.market-item-detail-article .js-market-item-detail-description',
    '.item-info-detail .booth-description',
    '.item-info-detail .market-item-detail-article .description'
  ].join(',');
  const titleSelector = [
    '.market-item-detail .summary h2',
    '.item-info-detail .summary h2',
    '.market-item-detail-article .summary h2',
    '.market-item-detail-article h1'
  ].join(',');
  function findTitle(document) {
    const wishlist = document.querySelector('#js-item-wishlist-button');
    const itemHeader = wishlist?.closest?.('header');
    return itemHeader?.querySelector('h2') || document.querySelector(titleSelector);
  }
  function placementTarget(document, title) {
    const wishlist = document.querySelector('#js-item-wishlist-button');
    return wishlist?.parentElement?.parentElement || title;
  }
  function readDescription(document) {
    return Array.from(document.querySelectorAll(descriptionSelector))
      .map(element => element.textContent || '')
      .join('\n');
  }
  const api = {normalize, hasWarning, isProductPage, descriptionSelector, readDescription, findTitle, placementTarget};
  root.VBSUnverifiedWarning = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const noteId = 'vbs-unverified-note';
  let timer;
  function scan() {
    if (!isProductPage(location.href)) {
      document.getElementById(noteId)?.remove();
      return;
    }
    const description = readDescription(document);
    const title = findTitle(document);
    const target = title && placementTarget(document, title);
    const note = document.getElementById(noteId);
    if (!description || !title || !target || !hasWarning(description)) {
      note?.remove();
      return;
    }
    if (note?.isConnected) {
      if (note.previousElementSibling !== target) target.insertAdjacentElement('afterend', note);
      return;
    }
    const element = document.createElement('small');
    element.id = noteId;
    element.className = 'vbs-unverified-note';
    element.textContent = '動作未検証の記載があります';
    element.setAttribute('role', 'note');
    target.insertAdjacentElement('afterend', element);
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scan, 80);
  }
  if (document.documentElement) {
    new MutationObserver(schedule).observe(document.documentElement, {childList:true, subtree:true, characterData:true});
  } else {
    const ready = new MutationObserver(() => {
      if (!document.documentElement) return;
      ready.disconnect();
      new MutationObserver(schedule).observe(document.documentElement, {childList:true, subtree:true, characterData:true});
      scan();
    });
    ready.observe(document, {childList:true});
  }
  window.addEventListener('popstate', schedule);
  root.navigation?.addEventListener('currententrychange', schedule);
  scan();
})(globalThis);
