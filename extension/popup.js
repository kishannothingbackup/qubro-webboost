const $ = (id) => document.getElementById(id);
const status = (t) => { $('status').textContent = t; };
chrome.storage.local.get(['backend', 'session', 'token'], (v) => {
  $('backend').value = v.backend || 'https://qubro-webboost.vercel.app';
  $('session').value = v.session || ''; $('token').value = v.token || '';
});
$('go').addEventListener('click', async () => {
  const backend = $('backend').value.replace(/\/$/, ''), session = $('session').value.trim(), token = $('token').value.trim();
  if (!backend || !session || !token) return status('Fill backend URL, session ID and host token first (create a session on the dashboard).');
  await chrome.storage.local.set({ backend, session, token });
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const { assets } = await chrome.tabs.sendMessage(tab.id, { type: 'collect' });
    if (!assets?.length) return status('No heavy images/models found on this page.');
    status(`Found ${assets.length} assets. Sending to helper devices…`);
    const created = await fetch(`${backend}/api/sessions/${session}/tasks`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hostToken: token, assets, targetWidth: 1080 }),
    }).then(r => r.json());
    if (created.error) return status(created.error);
    status(`Sent ${created.tasks.length} tasks. Waiting for helpers to finish…`);
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 3000));
      const s = await fetch(`${backend}/api/sessions/${session}?token=${token}`).then(r => r.json());
      const done = s.tasks.filter(t => t.status === 'done');
      status(`${done.length}/${created.tasks.length} optimized…`);
      if (done.length >= created.tasks.length || s.tasks.every(t => ['done', 'failed'].includes(t.status))) {
        const map = {};
        for (const t of done) map[t.assetUrl] = `${backend}/api/sessions/${session}/tasks/${t.id}/download?token=${token}`;
        const { swapped } = await chrome.tabs.sendMessage(tab.id, { type: 'swap', map });
        return status(`Done. Swapped ${swapped} image(s) for mobile-optimized WebP versions.`);
      }
    }
    status('Helpers are still working — check the dashboard, then run again to swap.');
  } catch (e) { status(`Error: ${e.message}`); }
});
