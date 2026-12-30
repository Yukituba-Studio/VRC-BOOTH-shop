globalThis.NoticeCenter = (() => {
  const key = 'noticeCenter:v1';
  const definitions = {
    rank: {color:'yellow', text:'現在、新しいショップ登録を受け付けていません。'},
    limit: {color:'red', text:'BOOTHの制限のため、読み込みを止めています。\nしばらく待ってください。'},
    read: {color:'blue', text:'BOOTHの画面が変わったため、一部表示できません。'},
    anonymous: {color:'blue', text:'匿名設定を更新しています。'},
    send: {color:'gray', text:'送信できませんでした。しばらく待ってください。'}
  };
  let chain = Promise.resolve();
  function active(state, now = Date.now()) {
    return Object.entries(state || {}).filter(([id, n]) => definitions[id] &&
      (!n.until || n.until > now)).map(([id, n]) => ({id, ...definitions[id], unread:!!n.unread}));
  }
  function update(action, id, until) {
    const work = chain.catch(() => {}).then(async () => {
      const saved = await chrome.storage.local.get(key);
      const state = saved[key] || {};
      const before = JSON.stringify(state);
      for (const [name, n] of Object.entries(state))
        if (!definitions[name] || (n.until && n.until <= Date.now())) delete state[name];
      if (action === 'report' && definitions[id]) {
        if (!state[id] || (until && until > (state[id].until || 0)))
          state[id] = {unread:true, ...(until ? {until} : {})};
      } else if (action === 'clear' && definitions[id]) delete state[id];
      else if (action === 'read') for (const n of Object.values(state)) n.unread = false;
      if (JSON.stringify(state) !== before) await chrome.storage.local.set({[key]:state});
    });
    chain = work;
    return work;
  }
    return {key, active, report:(id, until) => update('report', id,
    until || (id === 'send' ? Date.now() + 300000 : id === 'anonymous' ? Date.now() + 30000 : undefined)),
    clear:id => update('clear', id), read:() => update('read')};
})();
