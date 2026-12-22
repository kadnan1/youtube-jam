// Content script on music.youtube.com: watches the player, reports changes, and follows the Jam.
(function () {
  if (window.__ytjamContent) return;
  window.__ytjamContent = true;

  const { expectedPosition, decideCorrection } = window.YTJamSync;
  const root = document.documentElement;

  const C = {
    port: null,
    session: null,
    target: null, // shared state we should match: { state }
    suppressUntil: 0, // ignore our own play/pause/seek events until this time
    nav: null, // { videoId, startedAt, step }
    lastVid: null,
    lastRemaining: Infinity,
    advancing: false,
    video: null,
    needsClick: false,
  };

  // ---------- reading the player ----------
  const getVideo = () => document.querySelector('#movie_player video') || document.querySelector('video');
  const isAd = () => root.dataset.ytjamAd === '1';

  function currentVideoId() {
    if (root.dataset.ytjamVid) return root.dataset.ytjamVid;
    try { return new URL(location.href).searchParams.get('v'); } catch { return null; }
  }

  function nowPlaying() {
    const videoId = currentVideoId();
    if (!videoId) return null;
    const bar = document.querySelector('ytmusic-player-bar');
    const titleEl = bar && bar.querySelector('.title');
    const bylineEl = bar && bar.querySelector('.byline');
    // Prefer the player's own data (always matches the video id); fall back to the player bar text.
    const fromPlayer = root.dataset.ytjamVid === videoId;
    const title = (fromPlayer && root.dataset.ytjamTitle) || (titleEl && titleEl.textContent.trim()) || 'Unknown song';
    let artist = (fromPlayer && root.dataset.ytjamAuthor) || (bylineEl && bylineEl.textContent.trim().split('•')[0].trim()) || '';
    artist = artist.replace(/ - Topic$/, '');
    const img = bar && bar.querySelector('img.image, .thumbnail img, img');
    const thumb = (img && img.src && img.src.startsWith('http')) ? img.src : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    return { videoId, title, artist, thumb };
  }

  function localState() {
    const v = getVideo();
    const info = nowPlaying();
    if (!v || !info) return null;
    return { ...info, playing: !v.paused, position: v.currentTime || 0 };
  }

  // ---------- session helpers ----------
  const inJam = () => !!(C.session && C.session.code);
  const isHost = () => inJam() && C.session.isHost;
  const canControl = () => inJam() && C.session.canControl;
  const serverNow = () => Date.now() + ((C.session && C.session.clockOffset) || 0);
  const suppress = (ms = 1200) => { C.suppressUntil = Date.now() + ms; };

  function send(msg) {
    try { C.port && C.port.postMessage(msg); } catch {}
  }

  function report(heartbeat = false) {
    if (!canControl()) return;
    if (isAd()) return;
    const st = localState();
    if (!st) return;
    send({ type: 'report', state: st, heartbeat });
    if (!heartbeat) {
      // Our own action is now the truth: stop trying to pull back to the old state.
      if (isHost()) C.target = null;
      else C.target = { state: { ...st, at: serverNow() } };
    }
  }

  // ---------- changing songs ----------
  function navigateTo(videoId) {
    C.nav = { videoId, startedAt: Date.now(), step: 0 };
    suppress(4000);
    window.postMessage({ __ytjam: 'cmd', cmd: 'navigate', videoId }, '*');
  }

  function checkNav() {
    if (!C.nav) return;
    if (currentVideoId() === C.nav.videoId) {
      // Song loaded: shrink the "ignore my own events" window so real user actions count again soon.
      C.nav = null;
      C.suppressUntil = Math.min(C.suppressUntil, Date.now() + 1200);
      return;
    }
    const age = Date.now() - C.nav.startedAt;
    if (C.nav.step === 0 && age > 3000) {
      // The app didn't pick up the navigation: load the song straight into the player.
      C.nav.step = 1;
      suppress(4000);
      window.postMessage({ __ytjam: 'cmd', cmd: 'loadDirect', videoId: C.nav.videoId }, '*');
    } else if (C.nav.step === 1 && age > 7000) {
      // Last resort: open the song's page. The extension reconnects by itself after the reload.
      C.nav.step = 2;
      location.assign(`https://music.youtube.com/watch?v=${encodeURIComponent(C.nav.videoId)}`);
    }
  }

  function playItem(item) {
    if (!item) return;
    send({ type: 'queuePop', id: item.id });
    navigateTo(item.videoId);
    // Tell everyone once the new song is actually loaded.
    const started = Date.now();
    const wait = setInterval(() => {
      if (currentVideoId() === item.videoId) {
        clearInterval(wait);
        const v = getVideo();
        if (v && v.paused) v.play().catch(() => {});
        setTimeout(() => report(false), 600);
      } else if (Date.now() - started > 12000) clearInterval(wait);
    }, 300);
  }

  // ---------- following the shared state ----------
  function applyTarget() {
    if (!C.target || !inJam()) return;
    if (isAd()) return; // can't control ads; we'll catch up after
    const st = C.target.state;
    if (!st || !st.videoId) return;

    if (currentVideoId() !== st.videoId) {
      if (!C.nav || C.nav.videoId !== st.videoId) navigateTo(st.videoId);
      return;
    }
    const v = getVideo();
    if (!v || v.readyState < 1) return;

    if (st.playing && v.paused) {
      suppress();
      v.play().then(() => setNeedsClick(false)).catch(() => setNeedsClick(true));
    } else if (!st.playing && !v.paused) {
      suppress();
      v.pause();
    }

    const expected = expectedPosition(st, serverNow());
    const fix = decideCorrection(v.currentTime, expected, st.playing, v.duration);
    if (fix.action === 'seek') {
      suppress();
      v.currentTime = fix.to;
      v.playbackRate = 1;
    } else if (fix.action === 'rate') {
      if (v.playbackRate !== fix.rate) v.playbackRate = fix.rate;
    } else {
      if (v.playbackRate !== 1) v.playbackRate = 1;
      // The host only needs to apply a guest's change once; guests keep following.
      if (isHost() && (st.playing === !v.paused)) C.target = null;
    }
  }

  // ---------- events from the player ----------
  function bindVideo(v) {
    if (!v || v === C.video) return;
    C.video = v;
    const onUser = () => { if (Date.now() >= C.suppressUntil) report(false); };
    v.addEventListener('play', onUser);
    v.addEventListener('pause', () => {
      // Pauses right at the end of a song are just the track finishing.
      if (v.duration && v.duration - v.currentTime < 0.6) return;
      onUser();
    });
    v.addEventListener('seeked', onUser);
    v.addEventListener('timeupdate', () => maybeAdvance(v));
  }

  // Host: when a song is about to end and the Jam queue has songs, play the next queued song.
  function maybeAdvance(v) {
    if (!isHost() || C.advancing || isAd()) return;
    const q = C.session.queue || [];
    if (!q.length || v.paused || !v.duration || !isFinite(v.duration)) return;
    if (v.duration - v.currentTime < 1.0) {
      C.advancing = true;
      playItem(q[0]);
      setTimeout(() => { C.advancing = false; }, 5000);
    }
  }

  function tick() {
    const v = getVideo();
    bindVideo(v);
    checkNav();

    const vid = currentVideoId();
    if (vid && vid !== C.lastVid) {
      const prevRemaining = C.lastRemaining;
      const ours = C.nav && C.nav.videoId === vid;
      C.lastVid = vid;
      const info = nowPlaying();
      if (info) send({ type: 'nowPlaying', info });
      if (inJam() && !ours && Date.now() >= C.suppressUntil && C.target && C.target.state.videoId !== vid && !canControl()) {
        // We're following and YouTube Music jumped to its own next song: pull back to the Jam's song.
        applyTarget();
      } else if (isHost() && !ours && prevRemaining < 2.5 && (C.session.queue || []).length && !C.advancing) {
        // YouTube Music auto-played its own next song; the Jam queue goes first.
        C.advancing = true;
        playItem(C.session.queue[0]);
        setTimeout(() => { C.advancing = false; }, 5000);
      } else if (canControl() && !ours && Date.now() >= C.suppressUntil) {
        setTimeout(() => report(false), 800); // let the title load first
      }
    } else if (vid) {
      const info = nowPlaying();
      if (info && Math.random() < 0.1) send({ type: 'nowPlaying', info });
    }
    if (v && v.duration) C.lastRemaining = v.duration - v.currentTime;
    if (v) maybeAdvance(v);

    applyTarget();
    renderOverlay();
  }

  // ---------- overlay ----------
  let overlay;
  function setNeedsClick(on) { C.needsClick = on; renderOverlay(); }

  function renderOverlay() {
    if (!inJam()) { if (overlay) overlay.style.display = 'none'; return; }
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'ytjam-overlay';
      overlay.innerHTML = '<span class="ytjam-dot"></span><span class="ytjam-text"></span><button class="ytjam-sync" type="button">Click to start syncing</button>';
      overlay.querySelector('.ytjam-sync').addEventListener('click', () => {
        const v = getVideo();
        if (v) v.play().then(() => setNeedsClick(false)).catch(() => {});
        applyTarget();
      });
      document.body.appendChild(overlay);
    }
    overlay.style.display = 'flex';
    const s = C.session;
    const online = (s.members || []).filter((m) => m.connected).length;
    const role = s.isHost ? 'You are hosting' : 'Listening along';
    overlay.querySelector('.ytjam-text').textContent = `Jam ${s.code} · ${online} listening · ${role}`;
    overlay.querySelector('.ytjam-sync').style.display = C.needsClick ? 'inline-block' : 'none';
    overlay.classList.toggle('ytjam-offline', !s.connected);
  }

  // ---------- connection to the extension ----------
  function connectPort() {
    try { C.port = chrome.runtime.connect({ name: 'ytm' }); } catch { return; }
    C.port.onMessage.addListener((msg) => {
      switch (msg.type) {
        case 'session': {
          const wasHosting = isHost();
          C.session = msg.session;
          if (!inJam()) C.target = null;
          // Just started hosting: share what's playing right away.
          if (!wasHosting && isHost()) setTimeout(() => report(false), 300);
          renderOverlay();
          break;
        }
        case 'remoteState':
          // Guests follow everything. The host follows changes guests make (when guests are allowed to control).
          C.target = { state: msg.state };
          applyTarget();
          break;
        case 'playItem':
          if (isHost()) playItem(msg.item);
          break;
        case 'control':
          if (isHost()) doControl(msg.action);
          break;
        case 'ended': {
          C.target = null;
          const v = getVideo();
          if (v) v.playbackRate = 1;
          renderOverlay();
          break;
        }
      }
    });
    C.port.onDisconnect.addListener(() => {
      C.port = null;
      // The extension was reloaded or its worker restarted; reconnect shortly.
      setTimeout(connectPort, 1000);
    });
  }

  function doControl(action) {
    const v = getVideo();
    if (action === 'play' && v) v.play().catch(() => {});
    else if (action === 'pause' && v) v.pause();
    else if (action === 'next') {
      const q = (C.session && C.session.queue) || [];
      if (q.length) playItem(q[0]);
      else document.querySelector('ytmusic-player-bar .next-button')?.click();
    } else if (action === 'previous') document.querySelector('ytmusic-player-bar .previous-button')?.click();
  }

  // Invite links look like https://music.youtube.com/?jam=CODE (optionally &jamServer=wss://...)
  function checkInviteLink() {
    try {
      const url = new URL(location.href);
      const code = url.searchParams.get('jam');
      if (!code) return;
      const serverUrl = url.searchParams.get('jamServer') || undefined;
      send({ type: 'joinFromUrl', code, serverUrl });
      url.searchParams.delete('jam');
      url.searchParams.delete('jamServer');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    } catch {}
  }

  connectPort();
  checkInviteLink();
  setInterval(tick, 500);
  setInterval(() => { if (isHost() && C.video && !C.nav) report(true); }, 4000); // host heartbeat
})();
