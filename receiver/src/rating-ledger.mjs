// 評価の書き込みと管理操作を、1つのDurable Objectで順番に処理するための部品。
// KVは反映が遅れることがあるため、評価レコードと移行フラグはDurable Object側を正とする。
// データの形式とキーはKVのまま変えず、KVにも同じ内容を書く（管理画面の一覧用）。
// 評価の回数はDurable Objectのメモリで数える（KVは同じキーへの連続書き込みに失敗する）
export function consistentKv(kv, storage) {
  const counters = new Map();
  const counter = key => key.startsWith("rl:rating:");
  // KVの書き込みが一度失敗しても、少し待って送り直す
  const retry = async write => {
    try { await write(); }
    catch { await new Promise(resolve => setTimeout(resolve, 1100)); await write(); }
  };
  const owned = key => key.startsWith("rating:v2:") || key.startsWith("ban:") ||
    key.startsWith("unlimited:") || key === "rating-identity-migration:v1";
  return {
    async get(key) {
      if (counter(key)) return counters.get(key) ?? null;
      if (!owned(key)) return kv.get(key);
      const saved = await storage.get("kv:" + key);
      return saved === undefined ? kv.get(key) : saved; // null は削除済み
    },
    async put(key, value, options) {
      if (counter(key)) {
        if (counters.size >= 10000) counters.clear();
        counters.set(key, value);
        return;
      }
      if (owned(key)) await storage.put("kv:" + key, value);
      await retry(() => kv.put(key, value, options));
    },
    async delete(key) {
      if (owned(key)) await storage.put("kv:" + key, null);
      await retry(() => kv.delete(key));
    },
    list: options => kv.list(options),
    // KVの一覧は反映が遅れるため、Durable Object側のキーも合わせて返す
    async ownedKeys(prefix) {
      const names = new Set((await storage.list({ prefix: "kv:" + prefix })).keys());
      const result = new Set([...names].map(name => name.slice(3)));
      let cursor;
      do {
        const page = await kv.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
        for (const { name } of page.keys || []) result.add(name);
        cursor = page.list_complete ? null : page.cursor;
        if (!page.list_complete && !cursor) throw new Error("Incomplete key list");
      } while (cursor);
      return [...result];
    },
  };
}

export function createQueue() {
  let tail = Promise.resolve();
  return operation => {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  };
}
