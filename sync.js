// Shared, side-effect-free helpers used by the background worker, the content script and the tests.
(function (root) {
  const HARD_DRIFT = 1.5; // seconds: further off than this, jump straight to the right spot
  const SOFT_DRIFT = 0.35; // seconds: further off than this, gently speed up / slow down to catch up
  const SEEK_LEAD = 0.15; // seconds: seeking takes a moment, so aim slightly ahead

  /** Where the leader's song should be right now, in seconds. */
  function expectedPosition(state, serverNow) {
    if (!state) return 0;
    if (!state.playing) return state.position || 0;
    const elapsed = Math.max(0, (serverNow - (state.at || serverNow)) / 1000);
    return (state.position || 0) + elapsed;
  }

  /**
   * Decide how to fix the gap between where we are and where we should be.
   * Returns { action: 'seek', to } | { action: 'rate', rate } | { action: 'none' }.
   */
  function decideCorrection(actual, expected, playing, duration) {
    const drift = actual - expected;
    const abs = Math.abs(drift);
    if (abs >= HARD_DRIFT || (!playing && abs >= 0.5)) {
      let to = expected + (playing ? SEEK_LEAD : 0);
      if (duration && isFinite(duration)) to = Math.min(to, Math.max(0, duration - 0.5));
      return { action: 'seek', to: Math.max(0, to), drift };
    }
    if (playing && abs >= SOFT_DRIFT) return { action: 'rate', rate: drift > 0 ? 0.95 : 1.05, drift };
    return { action: 'none', drift };
  }

  /** Pull a YouTube video id out of the many link shapes people paste. Returns null if none. */
  function parseVideoId(input) {
    if (!input || typeof input !== 'string') return null;
    const text = input.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
    let url;
    try { url = new URL(text); } catch { return null; }
    const host = url.hostname.replace(/^www\.|^m\./, '');
    let id = null;
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'music.youtube.com') {
      id = url.searchParams.get('v');
      if (!id) {
        const m = url.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
        if (m) id = m[1];
      }
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  }

  /**
   * Clock offset (server minus local) from a ping round-trip.
   * The sample with the shortest round-trip is the most trustworthy.
   */
  function offsetFromPing(sentAt, receivedAt, serverTime) {
    const rtt = receivedAt - sentAt;
    return { rtt, offset: serverTime - (sentAt + rtt / 2) };
  }

  function bestOffset(samples) {
    if (!samples.length) return 0;
    return samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
  }

  const api = { HARD_DRIFT, SOFT_DRIFT, expectedPosition, decideCorrection, parseVideoId, offsetFromPing, bestOffset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YTJamSync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
