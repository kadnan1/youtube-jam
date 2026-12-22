// Popup UI. All real work happens in background.js; this just shows state and sends commands.
const $ = (id) => document.getElementById(id);
let S = null;

const call = (msg) => chrome.runtime.sendMessage(msg).then((s) => { if (s) render(s); return s; });

function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  for (const c of children) n.append(c);
  return n;
}

function inviteLink(s) {
  const url = new URL('https://music.youtube.com/');
  url.searchParams.set('jam', s.code);
  // Include the server address unless it's only on this computer, so friends end up on the same server.
  if (!/^ws:\/\/(localhost|127\.0\.0\.1)/.test(s.serverUrl)) url.searchParams.set('jamServer', s.serverUrl);
  return url.toString();
}

function flash(btn, text) {
  const old = btn.textContent;
  btn.textContent = text;
  setTimeout(() => { btn.textContent = old; }, 1200);
}

function render(s) {
  S = s;
  const inJam = !!s.code;
  $('lobby').hidden = inJam;
  $('jam').hidden = !inJam;

  $('conn').textContent = s.connected ? 'connected' : s.connecting ? 'connecting…' : inJam ? 'reconnecting…' : 'offline';
  $('conn').className = 'pill' + (s.connected ? ' on' : '');

  const msg = $('msg');
  const text = s.error || s.notice;
  msg.hidden = !text;
  msg.textContent = text || '';
  msg.className = 'msg' + (s.error ? '' : ' info');

  if (!inJam) {
    if (document.activeElement !== $('name')) $('name').value = s.name || '';
    if (document.activeElement !== $('server')) $('server').value = s.serverUrl || '';
    $('create').disabled = $('join').disabled = !!s.connecting;
    return;
  }

  $('jamCode').textContent = s.code;
  $('noTab').hidden = s.hasPlayerTab;

  const st = s.state;
  $('nowTitle').textContent = (st && st.videoId && st.title) || 'Nothing yet';
  $('nowArtist').textContent = (st && st.artist) || (s.isHost ? 'Play something on YouTube Music' : 'Waiting for the host to play something');
  $('nowThumb').src = (st && st.thumb) || 'icons/icon128.png';

  $('controls').hidden = !s.canControl;
  $('followHint').hidden = s.canControl;

  // Queue
  const q = $('queue');
  q.replaceChildren();
  $('queueCount').textContent = s.queue.length ? `(${s.queue.length})` : '';
  if (!s.queue.length) q.append(el('li', { className: 'empty', textContent: 'Queue is empty. Add a song below.' }));
  for (const item of s.queue) {
    const li = el('li', {}, [
      el('img', { src: item.thumb, alt: '' }),
      el('div', { className: 'grow' }, [
        el('div', { className: 'title', textContent: item.title }),
        el('div', { className: 'artist', textContent: [item.artist, `added by ${item.addedBy === s.you ? 'you' : item.addedByName}`].filter(Boolean).join(' · ') }),
      ]),
    ]);
    if (s.canControl) li.append(el('button', { textContent: 'Play now', onclick: () => call({ type: 'playNow', id: item.id }) }));
    if (s.isHost || item.addedBy === s.you) li.append(el('button', { textContent: '✕', title: 'Remove', onclick: () => call({ type: 'queueRemove', id: item.id }) }));
    q.append(li);
  }

  // People
  const p = $('people');
  p.replaceChildren();
  $('peopleCount').textContent = `(${s.members.length})`;
  for (const m of s.members) {
    const name = el('div', { className: 'grow' }, [m.name + (m.id === s.you ? ' (you)' : '')]);
    if (m.isHost) name.append(el('span', { className: 'badge', textContent: 'HOST' }));
    const li = el('li', { className: m.connected ? '' : 'offline' }, [name]);
    if (!m.connected) li.append(el('span', { className: 'hint', textContent: 'reconnecting' }));
    if (s.isHost && !m.isHost) li.append(el('button', { textContent: 'Remove', onclick: () => call({ type: 'kick', memberId: m.id }) }));
    p.append(li);
  }

  $('guestControlRow').hidden = !s.isHost;
  $('guestControl').checked = !!s.settings.allowGuestControl;
  $('leave').textContent = s.isHost ? 'End Jam for everyone' : 'Leave Jam';
}

// ---- wire up buttons ----
$('name').addEventListener('change', () => call({ type: 'setName', name: $('name').value.trim() }));
$('create').addEventListener('click', async () => {
  await call({ type: 'setName', name: $('name').value.trim() });
  call({ type: 'create' });
});
$('join').addEventListener('click', async () => {
  await call({ type: 'setName', name: $('name').value.trim() });
  call({ type: 'join', code: $('code').value });
});
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join').click(); });
$('saveServer').addEventListener('click', (e) => { call({ type: 'setServer', serverUrl: $('server').value }); flash(e.target, 'Saved'); });

$('copyLink').addEventListener('click', async (e) => { await navigator.clipboard.writeText(inviteLink(S)); flash(e.target, 'Copied!'); });
$('copyCode').addEventListener('click', async (e) => { await navigator.clipboard.writeText(S.code); flash(e.target, 'Copied!'); });
$('openPlayer').addEventListener('click', () => call({ type: 'openPlayer' }));
for (const b of document.querySelectorAll('#controls button')) b.addEventListener('click', () => call({ type: 'control', action: b.dataset.action }));
$('addCurrent').addEventListener('click', (e) => { call({ type: 'addCurrent' }); flash(e.target, 'Added'); });
$('addLink').addEventListener('click', async () => {
  const text = $('link').value.trim();
  if (!text) return;
  await call({ type: 'addLink', text });
  $('link').value = '';
});
$('link').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('addLink').click(); });
$('guestControl').addEventListener('change', (e) => call({ type: 'settings', settings: { allowGuestControl: e.target.checked } }));
$('leave').addEventListener('click', () => {
  if (S.isHost && !window.confirm('End the Jam for everyone?')) return;
  call({ type: 'leave' });
});
$('msg').addEventListener('click', () => call({ type: 'clearError' }));

chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === 'session') render(msg.session); });
call({ type: 'getState' });
