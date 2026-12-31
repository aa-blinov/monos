import test from 'node:test';
import assert from 'node:assert/strict';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import {
  buildCollabWsUrl,
  collabColorFor,
  collabDisplayName,
  createCollabSession,
} from './collab.js';

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.binaryType = 'arraybuffer';
    this.sent = [];
    this.listeners = new Map();
    FakeWebSocket.instances.push(this);
  }
  addEventListener(name, fn) {
    const list = this.listeners.get(name) || [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  emit(name, event = {}) {
    for (const fn of this.listeners.get(name) || []) fn(event);
  }
  open() {
    this.readyState = 1;
    this.emit('open');
  }
  send(bytes) {
    this.sent.push(new Uint8Array(bytes));
  }
  receive(bytes) {
    const copy = new Uint8Array(bytes);
    this.emit('message', { data: copy.buffer });
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

function encodeMetaFrame(payload) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, 2);
  encoding.writeVarString(enc, JSON.stringify(payload));
  return encoding.toUint8Array(enc);
}

test('collab helpers produce deterministic colors, display names, and ws URLs', () => {
  assert.equal(collabColorFor('user-1'), collabColorFor('user-1'));
  assert.match(collabColorFor('user-2'), /^#[0-9a-f]{6}$/i);
  assert.equal(collabDisplayName('alice@example.com'), 'alice');
  assert.equal(collabDisplayName(''), 'Guest');
  assert.equal(
    buildCollabWsUrl({ origin: 'https://monos.example', noteId: 'abc', shareId: 'sh1' }),
    'wss://monos.example/api/cloud/collab?noteId=abc&shareId=sh1',
  );
  assert.equal(
    buildCollabWsUrl({ origin: 'https://monos.example', noteId: 'abc', noteShareId: 'ns1' }),
    'wss://monos.example/api/cloud/collab?noteId=abc&noteShareId=ns1',
  );
  assert.equal(
    buildCollabWsUrl({ origin: 'http://127.0.0.1:5174', noteId: 'xyz' }),
    'ws://127.0.0.1:5174/api/cloud/collab?noteId=xyz',
  );
});

test('createCollabSession handles init/seed, peers, comments_changed, title_changed, checkpoint, and read-only guard', () => {
  FakeWebSocket.instances = [];
  const events = { seed: [], peers: [], saved: [], titles: [], comments: 0, status: [] };
  const session = createCollabSession({
    noteId: 'n1',
    shareId: 's1',
    user: { id: 'u1', email: 'bob@example.com' },
    origin: 'https://monos.example',
    WebSocketImpl: FakeWebSocket,
    checkpointDelayMs: 50,
    onSeed: (body) => events.seed.push(body),
    onPeersChange: (p) => events.peers.push(p),
    onSaved: (m) => events.saved.push(m),
    onTitleChange: (m) => events.titles.push(m),
    onCommentsChanged: () => { events.comments += 1; },
    onStatusChange: (s) => events.status.push(s),
  });

  const ws = FakeWebSocket.instances[0];
  assert.equal(ws.url, 'wss://monos.example/api/cloud/collab?noteId=n1&shareId=s1');
  ws.open();

  ws.receive(encodeMetaFrame({
    type: 'init',
    permission: 'write',
    version: 'v1',
    shouldSeed: true,
    initialBody: 'Hello',
    peers: [{ id: 'u1', email: 'bob@example.com', permission: 'write' }],
  }));
  assert.deepEqual(events.seed, ['Hello']);
  assert.equal(events.peers.length, 1);
  assert.equal(session.getStatus(), 'connected');

  session.markSeeded();
  session.sendTitle('Shared Title');
  session.flushCheckpoint('Hello world');
  const metaSent = ws.sent.filter((frame) => {
    const dec = decoding.createDecoder(frame);
    return decoding.readVarUint(dec) === 2;
  }).map((frame) => {
    const dec = decoding.createDecoder(frame);
    decoding.readVarUint(dec);
    return JSON.parse(decoding.readVarString(dec));
  });
  assert.deepEqual(metaSent, [
    { type: 'seeded' },
    { type: 'title', title: 'Shared Title' },
    { type: 'checkpoint', body: 'Hello world' },
  ]);

  ws.receive(encodeMetaFrame({ type: 'comments_changed' }));
  ws.receive(encodeMetaFrame({ type: 'title_changed', title: 'Remote Title', version: 'v2' }));
  ws.receive(encodeMetaFrame({ type: 'saved', version: 'v2' }));
  assert.equal(events.comments, 1);
  assert.equal(events.titles[0].title, 'Remote Title');
  assert.equal(events.saved[0].version, 'v2');

  ws.receive(encodeMetaFrame({ type: 'init', permission: 'read', version: 'v2', shouldSeed: false, peers: [] }));
  const before = ws.sent.length;
  session.flushCheckpoint('Should not send');
  session.sendTitle('Should not send');
  assert.equal(ws.sent.length, before, 'read-only collaborator must not send checkpoints or titles');

  session.destroy();
});

test('createCollabSession treats comment role as read-only for document mutations', () => {
  FakeWebSocket.instances = [];
  const session = createCollabSession({
    noteId: 'n2',
    noteShareId: 'ns-42',
    user: { id: 'u2', email: 'commenter@example.com' },
    origin: 'https://monos.example',
    WebSocketImpl: FakeWebSocket,
  });
  const ws = FakeWebSocket.instances[0];
  assert.equal(ws.url, 'wss://monos.example/api/cloud/collab?noteId=n2&noteShareId=ns-42');
  assert.equal(session.roomKey, 'sn:ns-42:n2');
  ws.open();
  ws.receive(encodeMetaFrame({ type: 'init', permission: 'comment', version: 'v1', shouldSeed: false, peers: [] }));
  assert.equal(session.getPermission(), 'comment');
  const sentBefore = ws.sent.length;
  session.sendTitle('Should not send');
  session.flushCheckpoint('Should not send');
  assert.equal(ws.sent.length, sentBefore);
  session.destroy();
});
