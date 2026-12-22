// YouTube Music Jam - sync server
// A tiny WebSocket relay that keeps a "room" of listeners in sync.
// It never touches audio: it only passes around "what is playing, where, and is it paused".

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8080;
const MAX_MEMBERS = 32; // same cap Spotify uses for a Jam
const MAX_QUEUE = 200;
const HOST_GRACE_MS = Number(process.env.HOST_GRACE_MS) || 60_000; // how long a room survives without its host
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid typos

/** @type {Map<string, Room>} */
const rooms = new Map();

/**
 * @typedef {{ id: string, name: string, ws: import('ws').WebSocket|null, joinedAt: number, connected: boolean }} Member
 * @typedef {{ id: string, videoId: string, title: string, artist: string, thumb: string, addedBy: string, addedByName: string }} QueueItem
 * @typedef {{ videoId: string|null, title: string, artist: string, thumb: string, playing: boolean, position: number, at: number, by: string|null }} PlayState
 * @typedef {{ code: string, hostId: string, members: Map<string, Member>, queue: QueueItem[], settings: { allowGuestControl: boolean }, state: PlayState, hostTimer: NodeJS.Timeout|null, createdAt: number }} Room
 */

function makeCode() {
  for (;;) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (!rooms.has(code)) return code;
  }
}

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const isVideoId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(v);

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function publicMembers(room) {
  return [...room.members.values()]
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((m) => ({ id: m.id, name: m.name, isHost: m.id === room.hostId, connected: m.connected }));
}

function snapshot(room, youId) {
  return {
    type: 'room',
    code: room.code,
    you: youId,
    hostId: room.hostId,
    members: publicMembers(room),
    queue: room.queue,
    settings: room.settings,
    state: room.state,
    serverTime: Date.now(),
  };
}

function broadcast(room, msg, exceptId = null) {
  for (const m of room.members.values()) if (m.id !== exceptId) send(m.ws, msg);
}

const broadcastMembers = (room) => broadcast(room, { type: 'members', hostId: room.hostId, members: publicMembers(room) });
const broadcastQueue = (room) => broadcast(room, { type: 'queue', queue: room.queue });

function endRoom(room, reason) {
  broadcast(room, { type: 'ended', reason });
  for (const m of room.members.values()) if (m.ws) m.ws.ctx = null;
  if (room.hostTimer) clearTimeout(room.hostTimer);
  rooms.delete(room.code);
}

function attach(ws, room, member) {
  // If this person was already connected from another socket (e.g. extension restarted), drop the old one.
  if (member.ws && member.ws !== ws) {
    member.ws.ctx = null;
    try { member.ws.close(4000, 'replaced'); } catch {}
  }
  member.ws = ws;
  member.connected = true;
  ws.ctx = { code: room.code, memberId: member.id };
  if (member.id === room.hostId && room.hostTimer) {
    clearTimeout(room.hostTimer);
    room.hostTimer = null;
  }
}

function handleCreate(ws, msg) {
  const clientId = str(msg.clientId, 64) || crypto.randomUUID();
  const code = makeCode();
  /** @type {Room} */
  const room = {
    code,
    hostId: clientId,
    members: new Map(),
    queue: [],
    settings: { allowGuestControl: false },
    state: { videoId: null, title: '', artist: '', thumb: '', playing: false, position: 0, at: Date.now(), by: null },
    hostTimer: null,
    createdAt: Date.now(),
  };
  const member = { id: clientId, name: str(msg.name, 40) || 'Host', ws: null, joinedAt: Date.now(), connected: true };
  room.members.set(clientId, member);
  rooms.set(code, room);
  attach(ws, room, member);
  send(ws, snapshot(room, clientId));
  log(`room ${code} created by ${member.name}`);
}

function handleJoin(ws, msg) {
  const code = str(msg.code, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const room = rooms.get(code);
  if (!room) return send(ws, { type: 'error', code: 'NOT_FOUND', message: `No Jam with code ${code || '(empty)'}. Check the code or ask the host for a new one.` });
  const clientId = str(msg.clientId, 64) || crypto.randomUUID();
  let member = room.members.get(clientId);
  if (!member) {
    if (room.members.size >= MAX_MEMBERS) return send(ws, { type: 'error', code: 'FULL', message: `This Jam is full (${MAX_MEMBERS} people max).` });
    member = { id: clientId, name: str(msg.name, 40) || 'Guest', ws: null, joinedAt: Date.now(), connected: true };
    room.members.set(clientId, member);
    log(`${member.name} joined ${code}`);
  } else if (msg.name) {
    member.name = str(msg.name, 40);
  }
  attach(ws, room, member);
  send(ws, snapshot(room, clientId));
  broadcastMembers(room);
}

function handleLeave(room, member) {
  if (member.id === room.hostId) return endRoom(room, 'The host ended the Jam.');
  room.members.delete(member.id);
  if (member.ws) member.ws.ctx = null;
  broadcastMembers(room);
}

function handleDisconnect(ws) {
  const ctx = ws.ctx;
  if (!ctx) return;
  const room = rooms.get(ctx.code);
  if (!room) return;
  const member = room.members.get(ctx.memberId);
  if (!member || member.ws !== ws) return;
  member.connected = false;
  member.ws = null;
  if (member.id === room.hostId) {
    // Give the host a minute to come back (page reload, flaky Wi-Fi) before ending the Jam, like Spotify does when the host leaves.
    room.hostTimer = setTimeout(() => {
      if (!room.members.get(room.hostId)?.connected) endRoom(room, 'The host left, so the Jam ended.');
    }, HOST_GRACE_MS);
    room.hostTimer.unref?.();
    broadcastMembers(room);
  } else {
    // Guests that drop are removed after a short while so the list stays accurate.
    setTimeout(() => {
      const m = room.members.get(member.id);
      if (m && !m.connected && rooms.has(room.code)) {
        room.members.delete(member.id);
        broadcastMembers(room);
      }
    }, 30_000).unref?.();
    broadcastMembers(room);
  }
}

function sanitizeState(s) {
  return {
    videoId: isVideoId(s.videoId) ? s.videoId : null,
    title: str(s.title, 200),
    artist: str(s.artist, 200),
    thumb: str(s.thumb, 500),
    playing: !!s.playing,
    position: Math.max(0, Math.min(Number(s.position) || 0, 24 * 3600)),
  };
}

function handleRoomMessage(ws, room, member, msg) {
  const isHost = member.id === room.hostId;
  switch (msg.type) {
    case 'state': {
      // The host's player is the source of truth. Guests may also steer it if the host allowed it.
      if (!isHost && !room.settings.allowGuestControl) return send(ws, { type: 'error', code: 'NO_CONTROL', message: 'Only the host can control playback in this Jam.' });
      if (!isHost && msg.heartbeat) return; // only the host sends periodic heartbeats
      room.state = { ...sanitizeState(msg.state || {}), at: Date.now(), by: member.id };
      broadcast(room, { type: 'state', state: room.state, serverTime: Date.now() }, member.id);
      return;
    }
    case 'queue:add': {
      const it = msg.item || {};
      if (!isVideoId(it.videoId)) return send(ws, { type: 'error', code: 'BAD_ITEM', message: 'That does not look like a YouTube Music song link.' });
      if (room.queue.length >= MAX_QUEUE) return send(ws, { type: 'error', code: 'QUEUE_FULL', message: 'The queue is full.' });
      room.queue.push({
        id: crypto.randomUUID(),
        videoId: it.videoId,
        title: str(it.title, 200) || 'Unknown song',
        artist: str(it.artist, 200),
        thumb: str(it.thumb, 500) || `https://i.ytimg.com/vi/${it.videoId}/hqdefault.jpg`,
        addedBy: member.id,
        addedByName: member.name,
      });
      return broadcastQueue(room);
    }
    case 'queue:remove': {
      const i = room.queue.findIndex((q) => q.id === msg.id);
      if (i === -1) return;
      // Host can remove anything, guests only what they added.
      if (!isHost && room.queue[i].addedBy !== member.id) return send(ws, { type: 'error', code: 'NO_PERMISSION', message: 'You can only remove songs you added.' });
      room.queue.splice(i, 1);
      return broadcastQueue(room);
    }
    case 'queue:pop': {
      // Host's player is moving on to a queued song. Remove it from the shared queue.
      if (!isHost && !room.settings.allowGuestControl) return;
      const i = room.queue.findIndex((q) => q.id === msg.id);
      if (i !== -1) { room.queue.splice(i, 1); broadcastQueue(room); }
      return;
    }
    case 'queue:playNow': {
      // Ask the host's player to start a specific queued song now.
      if (!isHost && !room.settings.allowGuestControl) return send(ws, { type: 'error', code: 'NO_CONTROL', message: 'Only the host can do that.' });
      const item = room.queue.find((q) => q.id === msg.id);
      if (!item) return;
      return send(room.members.get(room.hostId)?.ws, { type: 'playItem', item });
    }
    case 'control': {
      // Guest pressed "skip" etc. in the popup: forward to the host's player.
      if (!isHost && !room.settings.allowGuestControl) return send(ws, { type: 'error', code: 'NO_CONTROL', message: 'Only the host can control playback in this Jam.' });
      const action = ['play', 'pause', 'next', 'previous'].includes(msg.action) ? msg.action : null;
      if (!action) return;
      return send(room.members.get(room.hostId)?.ws, { type: 'control', action, by: member.name });
    }
    case 'settings': {
      if (!isHost) return;
      room.settings.allowGuestControl = !!msg.settings?.allowGuestControl;
      return broadcast(room, { type: 'settings', settings: room.settings });
    }
    case 'kick': {
      if (!isHost || msg.memberId === room.hostId) return;
      const target = room.members.get(msg.memberId);
      if (!target) return;
      send(target.ws, { type: 'ended', reason: 'The host removed you from the Jam.' });
      if (target.ws) target.ws.ctx = null;
      room.members.delete(target.id);
      return broadcastMembers(room);
    }
    case 'rename': {
      member.name = str(msg.name, 40) || member.name;
      return broadcastMembers(room);
    }
    case 'leave':
      return handleLeave(room, member);
  }
}

function onMessage(ws, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (!msg || typeof msg.type !== 'string') return;

  // Clock sync: lets each client learn the offset between its clock and the server's.
  if (msg.type === 'ping') return send(ws, { type: 'pong', t: msg.t, serverTime: Date.now() });
  if (msg.type === 'create') return handleCreate(ws, msg);
  if (msg.type === 'join') return handleJoin(ws, msg);

  const ctx = ws.ctx;
  const room = ctx && rooms.get(ctx.code);
  const member = room && room.members.get(ctx.memberId);
  if (!room || !member) return send(ws, { type: 'error', code: 'NOT_IN_ROOM', message: 'You are not in a Jam.' });
  handleRoomMessage(ws, room, member, msg);
}

function log(...args) {
  if (process.env.NODE_ENV !== 'test') console.log(new Date().toISOString(), ...args);
}

function createServer() {
  const server = http.createServer((req, res) => {
    // Simple health check page (useful for Render/Railway and for checking the server is up).
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`YouTube Music Jam server is running. Active Jams: ${rooms.size}\n`);
  });
  const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (data) => onMessage(ws, data.toString()));
    ws.on('close', () => handleDisconnect(ws));
    ws.on('error', () => {});
  });
  // Drop dead connections every 30s.
  const sweep = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, 30_000);
  sweep.unref?.();
  wss.on('close', () => clearInterval(sweep));
  server.on('close', () => { clearInterval(sweep); for (const r of rooms.values()) if (r.hostTimer) clearTimeout(r.hostTimer); rooms.clear(); });
  return { server, wss };
}

if (require.main === module) {
  const { server } = createServer();
  server.listen(PORT, () => log(`YouTube Music Jam server listening on port ${PORT}`));
}

module.exports = { createServer, rooms };
