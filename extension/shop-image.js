// Shared fixed-size shop thumbnail, with a local image while loading or on failure.
const ShopImages = (() => {
  const versions = new WeakMap();
  function set(image, value) {
    const version = (versions.get(image) || 0) + 1;
    versions.set(image, version);
    const fallback = chrome.runtime.getURL('loading.png');
    image.onerror = () => {
      if (image.src !== fallback) image.src = fallback;
    };
    image.referrerPolicy = 'no-referrer';
    image.src = fallback;
    let url;
    try { url = new URL(value); } catch { return; }
    if (typeof value !== 'string' || value.length > 2048 || url.protocol !== 'https:' ||
        url.hostname !== 'booth.pximg.net' || url.username || url.password || url.port) return;
    const preload = document.createElement('img');
    preload.referrerPolicy = 'no-referrer';
    preload.onload = () => {
      if (versions.get(image) === version) image.src = url.href;
    };
    preload.onerror = () => {};
    preload.src = url.href;
  }
  function create(size, value) {
    const image = document.createElement('img');
    image.className = 'thumb';
    image.alt = '';
    image.width = size;
    image.height = size;
    const px = size + 'px';
    Object.assign(image.style, {
      width: px, height: px, minWidth: px, minHeight: px, maxWidth: px, maxHeight: px,
      flex: '0 0 ' + px, objectFit: 'cover', borderRadius: '7px'
    });
    set(image, value);
    return image;
  }
  return {create, set};
})();
