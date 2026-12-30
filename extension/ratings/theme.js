globalThis.StarTheme = (() => {
  function parseColor(value) {
    const match = /^rgba?\(([^)]+)\)$/i.exec(value || '');
    if (!match) return null;
    const parts = match[1].trim().split(/[\s,\/]+/).map(Number);
    if (parts.length < 3 || parts.some(n => !Number.isFinite(n))) return null;
    return {r:parts[0], g:parts[1], b:parts[2], a:parts[3] ?? 1};
  }
  function classify({r, g, b}) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    // Near-neutral colors use brightness. Colored surfaces use their hue.
    if (max - min >= 16) {
      if (b > r || g > r) return 'cool';
      return 'warm';
    }
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 140 ? 'dark' : 'light';
  }
  function background(element, getStyle) {
    let r = 0, g = 0, b = 0, alpha = 0;
    for (let node = element; node && alpha < 0.999; node = node.parentElement) {
      const color = parseColor(getStyle(node).backgroundColor);
      if (!color) continue;
      const weight = color.a * (1 - alpha);
      r += color.r * weight; g += color.g * weight; b += color.b * weight;
      alpha += weight;
    }
    return {r:r + 255 * (1 - alpha), g:g + 255 * (1 - alpha), b:b + 255 * (1 - alpha)};
  }
  function contrastText({r, g, b}) {
    const linear = n => {
      const v = n / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    return luminance < 0.22 ? '#ffffff' : '#1f2937';
  }
  function accent({prices, buttons}, getStyle, surface) {
    const visible = node => (!node.getClientRects || node.getClientRects().length > 0) &&
      getStyle(node).visibility !== 'hidden';
    const usable = value => {
      const color = parseColor(value);
      return color && color.a >= 0.9 ? value : null;
    };
    for (const price of prices) {
      if (visible(price)) {
        const color = usable(getStyle(price).color);
        if (color) return color;
      }
    }
    for (const button of buttons) {
      const label = (button.textContent || button.value || '').trim().replace(/\s+/g, '');
      if (label !== 'カートに入れる' || !visible(button)) continue;
      const color = usable(getStyle(button).backgroundColor);
      if (color) return color;
    }
    return contrastText(background(surface, getStyle));
  }
  return {parseColor, classify, background, contrastText, accent};
})();
