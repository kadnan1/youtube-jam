process.env.NODE_ENV = 'test';
process.env.HOST_GRACE_MS = '300';

const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { createServer } = require('../server');

let server, wss, url;

test.before(async () => {
  ({ server, wss } = createServer());
  await new Promise((r) => server.listen(0, r));
  url = `ws://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(); server.close(r); }));

function client() {
  const ws = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const i = waiters.findIndex((w) => w.pred(m));
    if (i !== -1) waiters.splice(i, 1)[0].resolve(m);
    else inbox.push(m);
  });
  const api = {
    ws,
    open: () => new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next(type, extra = () => true) {
      const pred = (m) => m.type === type && extra(m);
      const i = inbox.findIndex(pred);
      if (i !== -1) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 2000);
      });
    },
    close: () => ws.close(),
  };
  return api;
}

async function setup() {
  const host = client(); await host.open();
  host.send({ type: 'create', name: 'Kai', clientId: 'host-1' });
  const room = await host.next('room');
  const guest = client(); await guest.open();
  guest.send({ type: 'join', code: room.code.toLowerCase(), name: 'Sam', clientId: 'guest-1' });
  const groom = await guest.next('room');
  await host.next('members', (m) => m.members.length === 2);
  return { host, guest, room, groom };
}

test('create and join a Jam', async () => {
  const { host, guest, room, groom } = await setup();
  assert.match(room.code, /^[A-Z2-9]{6}$/);
  assert.equal(room.hostId, 'host-1');
  assert.equal(groom.code, room.code);
  assert.deepEqual(groom.members.map((m) => [m.name, m.isHost]), [['Kai', true], ['Sam', false]]);
  host.close(); guest.close();
});

test('joining a wrong code gives a clear error', async () => {
  const c = client(); await c.open();
  c.send({ type: 'join', code: 'ZZZZZZ', name: 'x', clientId: 'x' });
  const err = await c.next('error');
  assert.equal(err.code, 'NOT_FOUND');
  c.close();
});

test('host playback state reaches guests; guests cannot steer by default', async () => {
  const { host, guest } = await setup();
  host.send({ type: 'state', state: { videoId: 'dQw4w9WgXcQ', title: 'Song', artist: 'Artist', playing: true, position: 42 } });
  const s = await guest.next('state');
  assert.equal(s.state.videoId, 'dQw4w9WgXcQ');
  assert.equal(s.state.position, 42);
  assert.equal(s.state.playing, true);
  assert.ok(s.state.at > 0);

  guest.send({ type: 'state', state: { videoId: 'dQw4w9WgXcQ', playing: false, position: 1 } });
  const err = await guest.next('error');
  assert.equal(err.code, 'NO_CONTROL');
  host.close(); guest.close();
});

test('host can let guests control playback', async () => {
  const { host, guest } = await setup();
  host.send({ type: 'settings', settings: { allowGuestControl: true } });
  await guest.next('settings', (m) => m.settings.allowGuestControl === true);
  guest.send({ type: 'state', state: { videoId: 'abcdefghijk', playing: false, position: 10 } });
  const s = await host.next('state');
  assert.equal(s.state.videoId, 'abcdefghijk');
  assert.equal(s.state.by, 'guest-1');
  guest.send({ type: 'control', action: 'next' });
  const c = await host.next('control');
  assert.equal(c.action, 'next');
  host.close(); guest.close();
});

test('shared queue: add, remove permissions, play now, pop', async () => {
  const { host, guest } = await setup();
  guest.send({ type: 'queue:add', item: { videoId: 'aaaaaaaaaaa', title: 'Guest pick' } });
  const q1 = await host.next('queue');
  assert.equal(q1.queue.length, 1);
  assert.equal(q1.queue[0].addedByName, 'Sam');
  host.send({ type: 'queue:add', item: { videoId: 'bbbbbbbbbbb', title: 'Host pick' } });
  const q2 = await guest.next('queue', (m) => m.queue.length === 2);

  guest.send({ type: 'queue:remove', id: q2.queue[1].id });
  assert.equal((await guest.next('error')).code, 'NO_PERMISSION');

  guest.send({ type: 'queue:add', item: { videoId: 'not a valid id!!' } });
  assert.equal((await guest.next('error')).code, 'BAD_ITEM');

  host.send({ type: 'queue:playNow', id: q2.queue[0].id });
  const p = await host.next('playItem');
  assert.equal(p.item.videoId, 'aaaaaaaaaaa');
  host.send({ type: 'queue:pop', id: p.item.id });
  const q3 = await guest.next('queue', (m) => m.queue.length === 1 && m.queue[0].title === 'Host pick');
  assert.equal(q3.queue[0].title, 'Host pick');
  host.close(); guest.close();
});

test('host can remove a guest', async () => {
  const { host, guest } = await setup();
  host.send({ type: 'kick', memberId: 'guest-1' });
  const e = await guest.next('ended');
  assert.match(e.reason, /removed/);
  const m = await host.next('members', (x) => x.members.length === 1);
  assert.equal(m.members[0].name, 'Kai');
  host.close(); guest.close();
});

test('host reconnecting within the grace period keeps the Jam alive', async () => {
  const { host, guest, room } = await setup();
  host.close();
  await guest.next('members', (m) => m.members.some((x) => x.isHost && !x.connected));
  const host2 = client(); await host2.open();
  host2.send({ type: 'join', code: room.code, clientId: 'host-1' });
  const r = await host2.next('room');
  assert.equal(r.hostId, 'host-1');
  await new Promise((res) => setTimeout(res, 450));
  host2.send({ type: 'state', state: { videoId: 'ccccccccccc', playing: true, position: 0 } });
  assert.equal((await guest.next('state')).state.videoId, 'ccccccccccc');
  host2.close(); guest.close();
});

test('Jam ends when the host leaves for good', async () => {
  const { host, guest } = await setup();
  host.close();
  const e = await guest.next('ended');
  assert.match(e.reason, /host left/);
  guest.close();
});

test('ping returns server time for clock sync', async () => {
  const c = client(); await c.open();
  c.send({ type: 'ping', t: 123 });
  const p = await c.next('pong');
  assert.equal(p.t, 123);
  assert.ok(Math.abs(p.serverTime - Date.now()) < 1000);
  c.close();
});
