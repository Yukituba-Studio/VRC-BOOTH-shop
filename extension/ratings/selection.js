// Read individual item records from the published JSON stream.
globalThis.StarSelection = (() => {
  function endOfValue(text) {
    let depth = 0, quoted = false, escaped = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        if (depth === 0) return -1;
        if (--depth === 0) return i + 1;
      }
    }
    return -1;
  }
  async function read(response, ids) {
    const wanted = new Set(ids), selected = {};
    let buffer = '', mode = '', foundHeader = false, finished = false;
    function feed(chunk, final = false) {
      buffer += chunk;
      if (!foundHeader) {
        const header = /"items"\s*:\s*([\[{])/.exec(buffer);
        if (!header) {
          if (buffer.length > 65536 || final) throw new Error('Invalid items header');
          return;
        }
        const version = /"version"\s*:\s*([12])\b/.exec(buffer.slice(0, header.index));
        if (!version || (version[1] === '2') !== (header[1] === '{')) throw new Error('Invalid items format');
        mode = header[1] === '{' ? 'object' : 'array';
        buffer = buffer.slice(header.index + header[0].length);
        foundHeader = true;
      }
      while (!finished) {
        buffer = buffer.trimStart();
        if (!buffer) break;
        if (buffer[0] === ',') { buffer = buffer.slice(1); continue; }
        if (buffer[0] === (mode === 'object' ? '}' : ']')) { finished = true; break; }
        let key = '', start = 0;
        if (mode === 'object') {
          const match = /^("(?:\\.|[^"\\])*")\s*:\s*/.exec(buffer);
          if (!match) break;
          key = JSON.parse(match[1]);
          start = match[0].length;
        }
        if (!buffer[start]) break;
        if (buffer[start] !== '{') throw new Error('Invalid item record');
        const end = endOfValue(buffer.slice(start));
        if (end < 0) break;
        if (mode === 'array' || wanted.has(key)) {
          const value = JSON.parse(buffer.slice(start, start + end));
          if (mode === 'array') key = String(value.itemId);
          if (wanted.has(key)) { selected[key] = value; wanted.delete(key); }
        }
        buffer = buffer.slice(start + end);
        if (!wanted.size) finished = true;
      }
      if (buffer.length > 8 * 1024 * 1024 || (final && !finished)) throw new Error('Incomplete items data');
    }
    if (!wanted.size) return {version:2, items:{}};
    if (response.body?.getReader) {
      const reader = response.body.getReader(), decoder = new TextDecoder();
      try {
        while (!finished) {
          const {done, value} = await reader.read();
          if (done) { feed(decoder.decode(), true); break; }
          feed(decoder.decode(value, {stream:true}));
        }
      } finally { if (finished) await reader.cancel().catch(() => {}); }
    } else feed(await response.text(), true);
    return mode === 'array' ? {version:1, items:Object.values(selected)} : {version:2, items:selected};
  }
  return {read};
})();
