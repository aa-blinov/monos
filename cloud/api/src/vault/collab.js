import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { authenticateSessionCookie } from '../auth/middleware.js';
import { CloudError } from '../errors.js';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_META = 2;

const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const HEARTBEAT_MS = 30_000;
const SEED_FALLBACK_MS = 3_000;

function writeReject(socket, status, text) {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* ignore */ }
  try { socket.destroy(); } catch { /* ignore */ }
}

function encodeMeta(payload) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_META);
  encoding.writeVarString(encoder, JSON.stringify(payload));
  return encoding.toUint8Array(encoder);
}

function sendBinary(ws, data) {
  if (ws.readyState === ws.OPEN) {
    try { ws.send(data); } catch { /* ignore */ }
  }
}

function peerListOf(room) {
  const seen = new Set();
  const peers = [];
  for (const client of room.clients.values()) {
    if (seen.has(client.user.id)) continue;
    seen.add(client.user.id);
    peers.push({
      id: client.user.id,
      email: client.user.email,
      permission: client.permission,
    });
  }
  return peers;
}

export function createCollabHub({
  repo,
  vaultRepo,
  vaultService,
  config,
  clock = () => Date.now(),
} = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const rooms = new Map();
  let heartbeatTimer = null;
  let attachedServer = null;
  let upgradeHandler = null;

  function broadcastBinary(room, data, excludeWs = null) {
    for (const ws of room.clients.keys()) {
      if (ws === excludeWs) continue;
      sendBinary(ws, data);
    }
  }

  function broadcastMeta(room, payload, excludeWs = null) {
    broadcastBinary(room, encodeMeta(payload), excludeWs);
  }

  function sendSyncStep1(room, ws) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, room.doc);
    sendBinary(ws, encoding.toUint8Array(encoder));
  }

  function sendFullAwareness(room, ws) {
    const states = room.awareness.getStates();
    if (states.size === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]),
    );
    sendBinary(ws, encoding.toUint8Array(encoder));
  }

  function sendInitAndSync(room, ws, client, { shouldSeed = false } = {}) {
    sendBinary(ws, encodeMeta({
      type: 'init',
      permission: client.permission,
      version: room.version,
      title: room.title,
      seeded: room.seeded,
      shouldSeed,
      initialBody: shouldSeed ? room.initialBody : '',
      peers: peerListOf(room),
    }));
    if (room.seeded || shouldSeed) {
      sendSyncStep1(room, ws);
      sendFullAwareness(room, ws);
    }
  }

  function assignNextSeeder(room) {
    if (room.seeded) return;
    if (room.seedTimer) {
      clearTimeout(room.seedTimer);
      room.seedTimer = null;
    }
    room.seedClientWs = null;
    for (const candidate of room.pendingClients) {
      const meta = room.clients.get(candidate);
      if (!meta || candidate.readyState !== candidate.OPEN) {
        room.pendingClients.delete(candidate);
        continue;
      }
      if (meta.permission !== 'write') continue;
      room.pendingClients.delete(candidate);
      room.seedClientWs = candidate;
      sendInitAndSync(room, candidate, meta, { shouldSeed: true });
      armSeedFallback(room);
      return;
    }
    // Fallback if only read-only clients are waiting.
    for (const candidate of room.pendingClients) {
      const meta = room.clients.get(candidate);
      if (!meta || candidate.readyState !== candidate.OPEN) {
        room.pendingClients.delete(candidate);
        continue;
      }
      room.pendingClients.delete(candidate);
      room.seedClientWs = candidate;
      sendInitAndSync(room, candidate, meta, { shouldSeed: true });
      armSeedFallback(room);
      return;
    }
  }

  function armSeedFallback(room) {
    if (room.seedTimer) clearTimeout(room.seedTimer);
    room.seedTimer = setTimeout(() => {
      room.seedTimer = null;
      if (!room.seeded) assignNextSeeder(room);
    }, SEED_FALLBACK_MS);
    room.seedTimer.unref?.();
  }

  function markRoomSeeded(room) {
    if (room.seeded) return;
    room.seeded = true;
    room.seedClientWs = null;
    if (room.seedTimer) {
      clearTimeout(room.seedTimer);
      room.seedTimer = null;
    }
    for (const pendingWs of [...room.pendingClients]) {
      room.pendingClients.delete(pendingWs);
      const pendingMeta = room.clients.get(pendingWs);
      if (!pendingMeta) continue;
      sendInitAndSync(room, pendingWs, pendingMeta, { shouldSeed: false });
    }
  }

  function getOrCreateRoom({ vaultId, noteId, bootstrap }) {
    const key = `${vaultId}:${noteId}`;
    let room = rooms.get(key);
    if (room) return room;

    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    room = {
      key,
      vaultId,
      noteId,
      doc,
      awareness,
      clients: new Map(),
      seeded: false,
      seedClientWs: null,
      seedTimer: null,
      pendingClients: new Set(),
      version: bootstrap.version,
      title: bootstrap.title || '',
      initialBody: bootstrap.body,
      lastSavedBody: bootstrap.body,
      writeChain: Promise.resolve(),
    };

    awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = added.concat(updated, removed);
      if (changed.length === 0) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
      const frame = encoding.toUint8Array(encoder);
      broadcastBinary(room, frame, origin && typeof origin === 'object' && 'readyState' in origin ? origin : null);
    });

    rooms.set(key, room);
    return room;
  }

  function destroyRoomIfEmpty(room) {
    if (room.clients.size > 0) return;
    if (room.seedTimer) {
      clearTimeout(room.seedTimer);
      room.seedTimer = null;
    }
    rooms.delete(room.key);
    try { room.awareness.destroy(); } catch { /* ignore */ }
    try { room.doc.destroy(); } catch { /* ignore */ }
  }

  function handleSyncMessage(room, ws, client, decoder) {
    const messageType = decoding.peekVarUint(decoder);
    // Strict read-only guard: never let a read-only collaborator push CRDT updates.
    if ((messageType === syncProtocol.messageYjsSyncStep2 || messageType === syncProtocol.messageYjsUpdate) && client.permission !== 'write') {
      // Allow initial seed only if server explicitly designated this socket as seeder.
      if (room.seeded || room.seedClientWs !== ws) return;
    }

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    const beforeState = Y.encodeStateVector(room.doc);
    syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);

    if (encoding.length(encoder) > 1) {
      sendBinary(ws, encoding.toUint8Array(encoder));
    }

    if (messageType === syncProtocol.messageYjsUpdate || messageType === syncProtocol.messageYjsSyncStep2) {
      const diff = Y.encodeStateAsUpdate(room.doc, beforeState);
      if (diff.byteLength > 2) {
        const fwd = encoding.createEncoder();
        encoding.writeVarUint(fwd, MSG_SYNC);
        syncProtocol.writeUpdate(fwd, diff);
        broadcastBinary(room, encoding.toUint8Array(fwd), ws);
      }
    }
  }

  function handleMetaMessage(room, ws, client, decoder) {
    let payload = null;
    try {
      payload = JSON.parse(decoding.readVarString(decoder));
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object') return;

    if (payload.type === 'seeded') {
      if (room.seedClientWs === ws || !room.seeded) {
        markRoomSeeded(room);
      }
      return;
    }

    if (payload.type === 'title') {
      if (client.permission !== 'write') return;
      if (typeof payload.title !== 'string') return;
      const nextTitle = payload.title;
      room.writeChain = room.writeChain.then(async () => {
        try {
          const saved = await vaultService.saveCollabNoteTitle({
            vaultId: room.vaultId,
            noteId: room.noteId,
            userId: client.user.id,
            title: nextTitle,
          });
          if (saved) {
            room.version = saved.version;
            room.title = saved.title;
            const frame = encodeMeta({
              type: 'title_changed',
              title: saved.title,
              version: saved.version,
              updatedBy: client.user.email,
            });
            for (const targetWs of room.clients.keys()) sendBinary(targetWs, frame);
          }
        } catch (err) {
          sendBinary(ws, encodeMeta({
            type: 'error',
            code: err instanceof CloudError ? err.code : 'save_failed',
            detail: err instanceof CloudError ? err.message : 'Failed to update note title',
          }));
        }
      });
      return;
    }

    if (payload.type === 'checkpoint') {
      if (client.permission !== 'write') return;
      if (typeof payload.body !== 'string') return;
      const body = payload.body;
      room.writeChain = room.writeChain.then(async () => {
        try {
          const saved = await vaultService.saveCollabNoteBody({
            vaultId: room.vaultId,
            noteId: room.noteId,
            userId: client.user.id,
            body,
          });
          if (saved) {
            room.version = saved.version;
            room.lastSavedBody = body;
            const frame = encodeMeta({
              type: 'saved',
              version: saved.version,
              updatedAt: saved.updatedAt,
              savedBy: client.user.email,
            });
            for (const targetWs of room.clients.keys()) sendBinary(targetWs, frame);
          }
        } catch (err) {
          sendBinary(ws, encodeMeta({
            type: 'error',
            code: err instanceof CloudError ? err.code : 'save_failed',
            detail: err instanceof CloudError ? err.message : 'Failed to save collaborative note',
          }));
        }
      });
    }
  }

  async function authorizeUpgrade(req) {
    const allowedOrigins = config?.allowedOrigins;
    const origin = req.headers?.origin;
    if (typeof origin !== 'string' || !Array.isArray(allowedOrigins) || !allowedOrigins.includes(origin)) {
      throw new CloudError(403, 'origin', 'Origin is not allowed');
    }

    const { user } = await authenticateSessionCookie({
      cookieHeader: req.headers?.cookie,
      repo,
      clock,
      requireVerifiedUser: true,
    });

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const noteId = String(parsedUrl.searchParams.get('noteId') || '').trim();
    const shareId = String(parsedUrl.searchParams.get('shareId') || '').trim();
    const noteShareId = String(parsedUrl.searchParams.get('noteShareId') || '').trim();
    if (!noteId) throw new CloudError(400, 'invalid_request', 'noteId is required');

    let vaultId = null;
    let permission = 'write';

    if (noteShareId) {
      const share = await vaultRepo.findNoteUserShareById?.(noteShareId);
      if (!share || (share.targetUserId !== user.id && share.ownerUserId !== user.id) || share.noteId !== noteId) {
        throw new CloudError(404, 'not_found', 'Shared note not found');
      }
      const note = await vaultRepo.findNote({ vaultId: share.ownerVaultId, noteId });
      if (!note) {
        throw new CloudError(404, 'not_found', 'Note not found');
      }
      vaultId = share.ownerVaultId;
      permission = share.ownerUserId === user.id ? 'write' : share.permission;
    } else if (shareId) {
      const share = await vaultRepo.findFolderShareById?.(shareId);
      if (!share || (share.targetUserId !== user.id && share.ownerUserId !== user.id)) {
        throw new CloudError(404, 'not_found', 'Shared folder not found');
      }
      const note = await vaultRepo.findNote({ vaultId: share.ownerVaultId, noteId });
      if (!note || !note.path.startsWith(`${share.folderPath}/`)) {
        throw new CloudError(404, 'not_found', 'Note not found in shared folder');
      }
      vaultId = share.ownerVaultId;
      permission = share.ownerUserId === user.id ? 'write' : share.permission;
    } else {
      const vault = await vaultRepo.ensureVault({ userId: user.id, vaultId: randomUUID() });
      if (!vault?.id) throw new CloudError(404, 'not_found', 'Vault not found');
      const note = await vaultRepo.findNote({ vaultId: vault.id, noteId });
      if (!note) throw new CloudError(404, 'not_found', 'Note not found');
      vaultId = vault.id;
      permission = 'write';
    }

    const bootstrap = await vaultService.readCollabBootstrap({ vaultId, noteId });
    return { user, vaultId, noteId, permission, bootstrap };
  }

  function handleConnection(ws, ctx) {
    const room = getOrCreateRoom(ctx);
    const client = {
      user: ctx.user,
      permission: ctx.permission,
      awarenessIds: new Set(),
      isAlive: true,
    };
    room.clients.set(ws, client);

    ws.on('pong', () => { client.isAlive = true; });

    if (room.seeded) {
      sendInitAndSync(room, ws, client, { shouldSeed: false });
    } else if (!room.seedClientWs) {
      room.seedClientWs = ws;
      sendInitAndSync(room, ws, client, { shouldSeed: true });
      armSeedFallback(room);
    } else {
      room.pendingClients.add(ws);
      sendBinary(ws, encodeMeta({
        type: 'init',
        permission: client.permission,
        version: room.version,
        seeded: false,
        shouldSeed: false,
        initialBody: '',
        peers: peerListOf(room),
      }));
    }

    broadcastMeta(room, { type: 'peers', peers: peerListOf(room) }, ws);

    ws.on('message', (raw, isBinary) => {
      if (!isBinary) return;
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      if (bytes.byteLength === 0) return;
      let decoder;
      try {
        decoder = decoding.createDecoder(bytes);
        const type = decoding.readVarUint(decoder);
        if (type === MSG_SYNC) {
          handleSyncMessage(room, ws, client, decoder);
        } else if (type === MSG_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder);
          // Track which awareness client IDs belong to this socket for disconnect cleanup.
          try {
            const inner = decoding.createDecoder(update);
            const count = decoding.readVarUint(inner);
            for (let i = 0; i < count; i += 1) {
              const clientId = decoding.readVarUint(inner);
              decoding.readVarUint(inner); // clock
              decoding.readVarString(inner); // state JSON
              client.awarenessIds.add(clientId);
            }
          } catch { /* ignore malformed tracking frame */ }
          awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
        } else if (type === MSG_META) {
          handleMetaMessage(room, ws, client, decoder);
        }
      } catch {
        /* ignore malformed binary frame */
      }
    });

    ws.on('close', () => {
      room.pendingClients.delete(ws);
      room.clients.delete(ws);
      if (client.awarenessIds.size > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, [...client.awarenessIds], 'disconnect');
        client.awarenessIds.clear();
      }
      if (!room.seeded && room.seedClientWs === ws) {
        assignNextSeeder(room);
      }
      if (room.clients.size > 0) {
        broadcastMeta(room, { type: 'peers', peers: peerListOf(room) });
      }
      destroyRoomIfEmpty(room);
    });
  }

  function attachToServer(server) {
    if (attachedServer === server) return;
    attachedServer = server;
    upgradeHandler = (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url || '/', 'http://localhost').pathname;
      } catch {
        writeReject(socket, 400, 'Bad Request');
        return;
      }
      if (pathname !== '/api/cloud/collab') return;

      authorizeUpgrade(req)
        .then((ctx) => {
          wss.handleUpgrade(req, socket, head, (ws) => {
            handleConnection(ws, ctx);
          });
        })
        .catch((err) => {
          const status = err instanceof CloudError ? err.status : 500;
          const text = status === 401 ? 'Unauthorized'
            : status === 403 ? 'Forbidden'
              : status === 404 ? 'Not Found'
                : status === 423 ? 'Locked'
                  : status === 400 ? 'Bad Request'
                    : 'Internal Server Error';
          writeReject(socket, status, text);
        });
    };
    server.on('upgrade', upgradeHandler);

    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        for (const room of rooms.values()) {
          for (const [ws, client] of room.clients.entries()) {
            if (!client.isAlive) {
              try { ws.terminate(); } catch { /* ignore */ }
              continue;
            }
            client.isAlive = false;
            try { ws.ping(); } catch { /* ignore */ }
          }
        }
      }, HEARTBEAT_MS);
      heartbeatTimer.unref?.();
    }
  }

  function notifyCommentsChanged(vaultId, noteId) {
    const room = rooms.get(`${vaultId}:${noteId}`);
    if (!room) return;
    const frame = encodeMeta({ type: 'comments_changed' });
    for (const ws of room.clients.keys()) sendBinary(ws, frame);
  }

  function notifyTitleChanged(vaultId, noteId, title) {
    const room = rooms.get(`${vaultId}:${noteId}`);
    if (!room || !title) return;
    room.title = String(title);
    const frame = encodeMeta({ type: 'title_changed', title: room.title });
    for (const ws of room.clients.keys()) sendBinary(ws, frame);
  }

  function close() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (attachedServer && upgradeHandler) {
      attachedServer.removeListener('upgrade', upgradeHandler);
      attachedServer = null;
      upgradeHandler = null;
    }
    for (const room of [...rooms.values()]) {
      if (room.seedTimer) {
        clearTimeout(room.seedTimer);
        room.seedTimer = null;
      }
      for (const ws of [...room.clients.keys()]) {
        try { ws.terminate(); } catch { /* ignore */ }
      }
      room.clients.clear();
      try { room.awareness.destroy(); } catch { /* ignore */ }
      try { room.doc.destroy(); } catch { /* ignore */ }
    }
    rooms.clear();
    try { wss.close(); } catch { /* ignore */ }
  }

  return { attachToServer, notifyCommentsChanged, notifyTitleChanged, close, roomCount: () => rooms.size };
}
