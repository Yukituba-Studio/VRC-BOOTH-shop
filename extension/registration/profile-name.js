// 自分のVRChatプロフィールを開いたときに、表示名だけを保存する（BOOTH側の登録ボタン用）
(() => {
  const PROFILE_PATH = /^\/home\/user\/(usr_[a-z0-9_-]{1,64})\/?$/i;
  let saved = '';

  function ownProfile() {
    const id = PROFILE_PATH.exec(location.pathname)?.[1];
    if (!id || !Array.from(document.querySelectorAll('button'))
      .some(button => button.textContent.trim() === 'Edit Profile')) return null;
    for (const link of document.querySelectorAll('a[href^="/home/user/"]')) {
      if (PROFILE_PATH.exec(link.getAttribute('href'))?.[1] !== id) continue;
      const name = link.querySelector('h1,h2,h3,h4,h5,h6')?.textContent.trim();
      if (name) return {id, name};
    }
    return null;
  }

  function remember() {
    const user = ownProfile();
    if (!user || saved === user.id + '\n' + user.name) return;
    saved = user.id + '\n' + user.name;
    chrome.storage.local.set({['registrationName:' + user.id]: user.name}).catch(() => { saved = ''; });
  }

  setInterval(remember, 2000);
  remember();
})();
