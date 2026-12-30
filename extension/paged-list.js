// Append only a viewport-sized batch when the user approaches the end.
globalThis.PagedList = {
  create(container, render, rowHeight, fallbackHeight) {
    let entries = [], offset = 0, sentinel = null;
    function appendBatch() {
      sentinel?.remove();
      sentinel = null;
      const height = container.clientHeight || fallbackHeight;
      const end = Math.min(entries.length, offset + Math.max(1, Math.ceil(height / rowHeight)));
      const nodes = [];
      while (offset < end) nodes.push(render(entries[offset++]));
      if (nodes.length) container.append(...nodes);
      if (offset < entries.length) {
        // A one-pixel scroll target also works when the first batch exactly fills the viewport.
        sentinel = document.createElement(container.tagName === 'UL' ? 'li' : 'div');
        sentinel.setAttribute('aria-hidden', 'true');
        Object.assign(sentinel.style, {height:'1px', margin:'0', padding:'0', listStyle:'none'});
        container.append(sentinel);
      }
    }
    container.addEventListener('scroll', () => {
      if (container.scrollHeight - container.scrollTop - container.clientHeight <= rowHeight * 2)
        appendBatch();
    });
    return {
      reset(items) {
        entries = items;
        offset = 0;
        sentinel = null;
        container.replaceChildren();
        container.scrollTop = 0;
        appendBatch();
      }
    };
  }
};
