// Runs inside YouTube Music's own page (the "MAIN" world) so it can reach the player object.
// It publishes what is playing as attributes on <html>, and changes songs when the extension asks.
(function () {
  if (window.__ytjamBridge) return;
  window.__ytjamBridge = true;

  const root = document.documentElement;
  const player = () => document.getElementById('movie_player');

  function publish() {
    try {
      const p = player();
      const data = p && typeof p.getVideoData === 'function' ? p.getVideoData() : null;
      const isAd = !!(p && p.classList && p.classList.contains('ad-showing'));
      root.dataset.ytjamVid = (data && data.video_id) || '';
      root.dataset.ytjamTitle = (data && data.title) || '';
      root.dataset.ytjamAuthor = (data && data.author) || '';
      root.dataset.ytjamAd = isAd ? '1' : '0';
    } catch (e) {
      // Player not ready yet.
    }
  }
  setInterval(publish, 400);

  function navigate(videoId) {
    const endpoint = {
      clickTrackingParams: '',
      commandMetadata: { webCommandMetadata: { url: '/watch?v=' + videoId, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
      watchEndpoint: { videoId },
    };
    // 1) Ask the YouTube Music app to navigate the way it does when you click a song (keeps the UI in sync).
    const app = document.querySelector('ytmusic-app');
    try {
      if (app && typeof app.navigate_ === 'function') { app.navigate_(endpoint); return 'navigate_'; }
    } catch (e) {}
    try {
      const target = document.querySelector('ytmusic-player-bar') || app || document.body;
      target.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
      return 'yt-navigate';
    } catch (e) {}
    return 'none';
  }

  function loadDirect(videoId) {
    const p = player();
    if (p && typeof p.loadVideoById === 'function') { p.loadVideoById(videoId); return true; }
    return false;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__ytjam !== 'cmd') return;
    const { cmd, videoId } = e.data;
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId || '')) return;
    let result = null;
    if (cmd === 'navigate') result = navigate(videoId);
    else if (cmd === 'loadDirect') result = loadDirect(videoId);
    window.postMessage({ __ytjam: 'result', cmd, videoId, result }, '*');
    setTimeout(publish, 100);
  });
})();
