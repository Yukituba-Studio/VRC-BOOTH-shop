(function (root) {
  const stepMs = 110;
  function delayForIndex(index) {
    return Math.max(0, Math.floor(Number(index) || 0)) * stepMs;
  }
  function play(cards) {
    for (const [index, card] of (cards || []).entries()) {
      if (!card?.classList || !card?.style) continue;
      const delay = delayForIndex(index);
      card.style.setProperty('--vrbooth-pack-enter-delay', `${delay}ms`);
      card.classList.add('vrbooth-pack-enter');
      let timer;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        card.classList.remove('vrbooth-pack-enter');
        card.style.removeProperty('--vrbooth-pack-enter-delay');
      };
      card.addEventListener('animationend', cleanup, {once:true});
      timer = setTimeout(cleanup, delay + 600);
      timer?.unref?.();
    }
  }
  const api = {delayForIndex, play};
  root.BoothPackEntrance = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
