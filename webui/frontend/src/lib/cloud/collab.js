import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { COLLAB_PALETTE, collabColorFor, collabDisplayName } from './collab-identity.js';

export { COLLAB_PALETTE, collabColorFor, collabDisplayName };

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_META = 2;
const FATAL_CLOSE_CODES = new Set([4001, 4003, 4004, 1008]);
const DISCONNECT_GRACE_MS = 2500;

export function buildCollabWsUrl({ origin, noteId, shareId = '', noteShareId = '' }) {
  const base = String(origin || '').replace(/^http/i, 'ws').replace(/\/+$/, '');
  const params = new URLSearchParams({ noteId: String(noteId || '') });
  if (shareId) params.set('shareId', String(shareId));
  if (noteShareId) params.set('noteShareId', String(noteShareId));
  return `${base}/api/cloud/collab?${params.toString()}`;
}

function encodeMeta(payload) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_META);
  encoding.writeVarString(encoder, JSON.stringify(payload));
  return encoding.toUint8Array(encoder);
}

export function createCollabSession({
  noteId,
  shareId = '',
  noteShareId = '',
  user = null,
  origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
  onSeed = null,
  onSaved = null,
  onTitleChange = null,
  onPeersChange = null,
  onCommentsChanged = null,
  onStatusChange = null,
  onError = null,
  WebSocketImpl = typeof WebSocket !== 'undefined' ? WebSocket : null,
  checkpointDelayMs = 1200,
} = {}) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const localUser = {
    id: user?.id || 'local',
    email: user?.email || '',
    name: collabDisplayName(user?.email),
    color: collabColorFor(user?.id || user?.email),
  };
  awareness.setLocalStateField('user', localUser);

  const roomKey = noteShareId
    ? `sn:${noteShareId}:${noteId}`
    : shareId
      ? `s:${shareId}:${noteId}`
      : `n:${noteId}`;
  const wsUrl = buildCollabWsUrl({ origin, noteId, shareId, noteShareId });

  let ws = null;
  let destroyed = false;
  let permission = 'write';
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let disconnectGraceTimer = null;
  let checkpointTimer = null;
  let pendingCheckpointBody = null;
  let status = 'connecting';
  let fatalClosed = false;

  function clearDisconnectGrace() {
    if (disconnectGraceTimer) {
      clearTimeout(disconnectGraceTimer);
      disconnectGraceTimer = null;
    }
  }

  function setStatus(next) {
    if (status === next) return;
    status = next;
    onStatusChange?.(next);
  }

  function sendBytes(bytes) {
    if (ws && ws.readyState === 1) {
      try { ws.send(bytes); } catch { /* ignore */ }
    }
  }

  function onDocUpdate(update, updateOrigin) {
    if (destroyed || updateOrigin === 'remote') return;
    if (permission !== 'write' && updateOrigin !== 'seed') return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    sendBytes(encoding.toUint8Array(encoder));
  }

  function onAwarenessUpdate({ added, updated, removed }, updateOrigin) {
    if (destroyed || updateOrigin === 'remote') return;
    const changed = added.concat(updated, removed);
    if (changed.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
    sendBytes(encoding.toUint8Array(encoder));
  }

  doc.on('update', onDocUpdate);
  awareness.on('update', onAwarenessUpdate);

  function scheduleReconnect() {
    if (destroyed || fatalClosed || reconnectTimer || !WebSocketImpl) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const baseDelay = Math.min(15_000, 1000 * Math.pow(2, reconnectAttempt));
    const jitter = Math.floor(Math.random() * 400);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, baseDelay + jitter);
  }

  function handleMessage(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength === 0) return;
    let decoder;
    try {
      decoder = decoding.createDecoder(bytes);
      const type = decoding.readVarUint(decoder);
      if (type === MSG_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, doc, 'remote');
        if (encoding.length(encoder) > 1) {
          sendBytes(encoding.toUint8Array(encoder));
        }
      } else if (type === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(awareness, update, 'remote');
      } else if (type === MSG_META) {
        const msg = JSON.parse(decoding.readVarString(decoder));
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'init') {
          clearDisconnectGrace();
          permission = msg.permission === 'write'
            ? 'write'
            : (msg.permission === 'comment' ? 'comment' : 'read');
          onPeersChange?.(Array.isArray(msg.peers) ? msg.peers : []);
          if (msg.shouldSeed) {
            onSeed?.(String(msg.initialBody ?? ''));
          }
          setStatus('connected');
        } else if (msg.type === 'peers') {
          onPeersChange?.(Array.isArray(msg.peers) ? msg.peers : []);
        } else if (msg.type === 'saved') {
          onSaved?.(msg);
        } else if (msg.type === 'title_changed') {
          onTitleChange?.(msg);
        } else if (msg.type === 'comments_changed') {
          onCommentsChanged?.();
        } else if (msg.type === 'error') {
          onError?.(msg);
        }
      }
    } catch {
      /* ignore malformed frame */
    }
  }

  function connect() {
    if (destroyed || !WebSocketImpl) return;
    setStatus(reconnectAttempt > 0 ? 'reconnecting' : 'connecting');
    try {
      ws = new WebSocketImpl(wsUrl);
      ws.binaryType = 'arraybuffer';
    } catch {
      scheduleReconnect();
      return;
    }

    ws.addEventListener('open', () => {
      if (destroyed) {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      reconnectAttempt = 0;
      const syncEncoder = encoding.createEncoder();
      encoding.writeVarUint(syncEncoder, MSG_SYNC);
      syncProtocol.writeSyncStep1(syncEncoder, doc);
      sendBytes(encoding.toUint8Array(syncEncoder));

      const awEncoder = encoding.createEncoder();
      encoding.writeVarUint(awEncoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(awEncoder, awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]));
      sendBytes(encoding.toUint8Array(awEncoder));
    });

    ws.addEventListener('message', (event) => {
      if (destroyed) return;
      if (event.data instanceof ArrayBuffer) {
        handleMessage(new Uint8Array(event.data));
      } else if (ArrayBuffer.isView(event.data)) {
        handleMessage(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength));
      }
    });

    ws.addEventListener('close', (event) => {
      if (destroyed) return;
      const code = Number(event?.code || 0);
      if (FATAL_CLOSE_CODES.has(code)) {
        fatalClosed = true;
        clearDisconnectGrace();
        onPeersChange?.([]);
        setStatus('disconnected');
        return;
      }
      if (!disconnectGraceTimer) {
        setStatus('reconnecting');
        disconnectGraceTimer = setTimeout(() => {
          disconnectGraceTimer = null;
          if (destroyed) return;
          onPeersChange?.([]);
          setStatus('disconnected');
        }, DISCONNECT_GRACE_MS);
      }
      scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      /* close listener drives reconnect */
    });
  }

  function markSeeded() {
    sendBytes(encodeMeta({ type: 'seeded' }));
  }

  function sendTitle(title) {
    const clean = String(title || '').replace(/[\r\n]/g, ' ').trim();
    if (permission !== 'write' || !clean) return;
    sendBytes(encodeMeta({ type: 'title', title: clean }));
  }

  function flushCheckpoint(body = undefined) {
    if (checkpointTimer) {
      clearTimeout(checkpointTimer);
      checkpointTimer = null;
    }
    const toSend = body !== undefined ? body : pendingCheckpointBody;
    pendingCheckpointBody = null;
    if (permission !== 'write' || typeof toSend !== 'string') return;
    sendBytes(encodeMeta({ type: 'checkpoint', body: toSend }));
  }

  function sendCheckpoint(body) {
    if (permission !== 'write' || typeof body !== 'string') return;
    pendingCheckpointBody = body;
    if (checkpointTimer) clearTimeout(checkpointTimer);
    checkpointTimer = setTimeout(() => {
      checkpointTimer = null;
      const next = pendingCheckpointBody;
      pendingCheckpointBody = null;
      if (typeof next === 'string') sendBytes(encodeMeta({ type: 'checkpoint', body: next }));
    }, checkpointDelayMs);
  }

  const onOnline = () => {
    if (destroyed || fatalClosed) return;
    if (!ws || ws.readyState !== 1) {
      reconnectAttempt = 0;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      connect();
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onOnline);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', onOnline);
    }
    clearDisconnectGrace();
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (checkpointTimer) { clearTimeout(checkpointTimer); checkpointTimer = null; }
    doc.off('update', onDocUpdate);
    awareness.off('update', onAwarenessUpdate);
    try { awareness.destroy(); } catch { /* ignore */ }
    if (ws) {
      try { ws.close(); } catch { /* ignore */ }
      ws = null;
    }
    try { doc.destroy(); } catch { /* ignore */ }
  }

  connect();

  return {
    doc,
    awareness,
    provider: { awareness },
    user: localUser,
    roomKey,
    getPermission: () => permission,
    getStatus: () => status,
    markSeeded,
    sendTitle,
    sendCheckpoint,
    flushCheckpoint,
    destroy,
  };
}
