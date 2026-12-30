(() => {
  function parse(html, base, search, shopKeys) {
    const listing = BoothPage.readPackListing(html, base, shopKeys);
    const cards = [];
    for (const {id, key, element} of listing.cards) {
      const copy = element.cloneNode(true);
      copy.classList.remove('vrbooth-product-hidden');
      for (const el of [copy, ...copy.querySelectorAll('*')]) {
        if (el.matches('script, iframe, object, embed')) { el.remove(); continue; }
        for (const attr of Array.from(el.attributes)) {
          if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
          else if (['href', 'src', 'data-src'].includes(attr.name) && attr.value && !attr.value.startsWith('#')) {
            try { el.setAttribute(attr.name, new URL(attr.value, base).href); } catch {}
          }
        }
      }
      cards.push({id, key, html: copy.outerHTML});
    }
    const next = BoothPacker.nextUrl(listing.next, base, search);
    return {cards, next};
  }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.target !== 'pack-parser') return false;
    try { reply({ok: true, page: parse(message.html, message.base, message.search, message.keys)}); }
    catch { reply({ok: false}); }
    return false;
  });
})();
