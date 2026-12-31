globalThis.UpdateNotice = (() => {
  function parts(version) {
    if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}$/.test(version)) return null;
    const values = version.split('.').map(Number);
    return values.every(n => n <= 65535) && values.some(Boolean) ? values : null;
  }
  function newer(remote, current) {
    const a = parts(remote), b = parts(current);
    if (!a || !b) return false;
    for (let i = 0; i < 4; i++) {
      const difference = (a[i] || 0) - (b[i] || 0);
      if (difference) return difference > 0;
    }
    return false;
  }
  function boothUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          !(url.hostname === 'booth.pm' || /^[a-z0-9-]+\.booth\.pm$/.test(url.hostname)) ||
          !/^\/(?:(?:[a-z]{2}(?:-[a-z]{2})?)\/)?items\/\d+\/?$/i.test(url.pathname)) return null;
      return url.href;
    } catch { return null; }
  }
  function releaseUrl(value, version) {
    if (!parts(version)) return null;
    const expected = 'https://github.com/Yukituba-Studio/VRC-BOOTH-shop/releases/download/v' +
      version + '/VRC-BOOTH-shop-' + version + '.zip';
    return value === expected ? expected : null;
  }
  async function check(config, current, fetcher = fetch) {
    if (!config?.jsonUrl) return null;
    try {
      const response = await fetcher(config.jsonUrl, {cache:'no-store', signal:AbortSignal.timeout(10000)});
      if (!response.ok) return null;
      const data = await response.json();
      const url = releaseUrl(data.downloadUrl, data.version) ||
        boothUrl(config.productUrl || data.boothUrl);
      return url && newer(data.version, current) ? {version:data.version, url} : null;
    } catch { return null; }
  }
  return {newer, boothUrl, releaseUrl, check};
})();
