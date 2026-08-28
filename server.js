/**
 * MyMeet - Video/Audio Meeting Server
 * Express + WebSocket signaling server for WebRTC peer connections
 */

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// Limits
const MAX_ROOMS = 1000;
const MAX_USERS_PER_ROOM = 50;
const WS_MESSAGE_MAX_BYTES = 64 * 1024; // 64 KB

// ---------------------------------------------------------------------------
// Express setup
// ---------------------------------------------------------------------------
const app = express();
const server = http.createServer(app);

app.use(express.static(path.join(__dirname, 'public')));

// Health-check endpoint (Railway / load-balancers)
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// SPA-style routes — serve room.html for /room/:id
app.get('/room/:id', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'room.html'));
});

// ---------------------------------------------------------------------------
// Room manager
// ---------------------------------------------------------------------------

/** @type {Map<string, Map<string, import('ws').WebSocket>>}  roomId → (userId → ws) */
const rooms = new Map();

/** @type {Map<import('ws').WebSocket, { userId: string, roomId: string }>} */
const clientMeta = new Map();

function generateRoomId() {
  return uuidv4().slice(0, 8); // 8-char short id
}

function joinRoom(roomId, ws, userId) {
  if (!rooms.has(roomId)) {
    if (rooms.size >= MAX_ROOMS) return { ok: false, reason: 'Server is at capacity' };
    rooms.set(roomId, new Map());
  }
  const room = rooms.get(roomId);
  if (room.size >= MAX_USERS_PER_ROOM) {
    return { ok: false, reason: 'Room is full' };
  }
  room.set(userId, ws);
  clientMeta.set(ws, { userId, roomId });
  return { ok: true };
}

function leaveRoom(ws) {
  const meta = clientMeta.get(ws);
  if (!meta) return null;
  const { roomId, userId } = meta;
  const room = rooms.get(roomId);
  if (room) {
    room.delete(userId);
    if (room.size === 0) rooms.delete(roomId);
  }
  clientMeta.delete(ws);
  return { roomId, userId };
}

function broadcastToRoom(roomId, message, excludeWs = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const payload = typeof message === 'string' ? message : JSON.stringify(message);
  for (const [uid, clientWs] of room) {
    if (clientWs !== excludeWs && clientWs.readyState === 1) {
      clientWs.send(payload);
    }
  }
}

function getRoomUsers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  return [...room.keys()];
}

// ---------------------------------------------------------------------------
// WebSocket signaling server
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ server, maxPayload: WS_MESSAGE_MAX_BYTES });

wss.on('connection', (ws) => {
  log('ws', 'New WebSocket connection');

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return sendTo(ws, { type: 'error', message: 'Invalid JSON' });
    }

    if (!msg || typeof msg.type !== 'string') {
      return sendTo(ws, { type: 'error', message: 'Missing message type' });
    }

    handleMessage(ws, msg);
  });

  ws.on('close', () => {
    const info = leaveRoom(ws);
    if (info) {
      const { roomId, userId } = info;
      log('room', `User ${userId} left room ${roomId}`);
      broadcastToRoom(roomId, { type: 'user-left', userId });
    }
  });

  ws.on('error', (err) => log('error', `WebSocket error: ${err.message}`));
});

function handleMessage(ws, msg) {
  switch (msg.type) {
    // ---- Room management ---------------------------------------------------
    case 'create-room': {
      const roomId = generateRoomId();
      const userId = msg.userId || uuidv4().slice(0, 12);
      const result = joinRoom(roomId, ws, userId);
      if (!result.ok) return sendTo(ws, { type: 'error', message: result.reason });
      log('room', `User ${userId} created & joined room ${roomId}`);
      sendTo(ws, {
        type: 'room-created',
        roomId,
        userId,
        users: getRoomUsers(roomId),
      });
      break;
    }

    case 'join-room': {
      const { roomId } = msg;
      if (!roomId || typeof roomId !== 'string' || roomId.length > 64) {
        return sendTo(ws, { type: 'error', message: 'Invalid room ID' });
      }
      const userId = msg.userId || uuidv4().slice(0, 12);
      const result = joinRoom(roomId, ws, userId);
      if (!result.ok) return sendTo(ws, { type: 'error', message: result.reason });
      log('room', `User ${userId} joined room ${roomId}`);

      // Notify existing users
      broadcastToRoom(roomId, { type: 'user-joined', userId }, ws);

      // Send current user list to the joiner
      sendTo(ws, {
        type: 'room-joined',
        roomId,
        userId,
        users: getRoomUsers(roomId),
      });
      break;
    }

    case 'leave-room': {
      const info = leaveRoom(ws);
      if (info) {
        log('room', `User ${info.userId} left room ${info.roomId}`);
        broadcastToRoom(info.roomId, { type: 'user-left', userId: info.userId });
        sendTo(ws, { type: 'room-left' });
      }
      break;
    }

    // ---- WebRTC signaling --------------------------------------------------
    case 'offer':
    case 'answer':
    case 'ice-candidate': {
      const meta = clientMeta.get(ws);
      if (!meta) return sendTo(ws, { type: 'error', message: 'Not in a room' });

      if (!msg.target || typeof msg.target !== 'string') {
        return sendTo(ws, { type: 'error', message: 'Missing target user' });
      }

      const room = rooms.get(meta.roomId);
      if (!room) return sendTo(ws, { type: 'error', message: 'Room not found' });

      const targetWs = room.get(msg.target);
      if (!targetWs || targetWs.readyState !== 1) {
        return sendTo(ws, { type: 'error', message: 'Target user not connected' });
      }

      sendTo(targetWs, {
        type: msg.type,
        from: meta.userId,
        data: msg.data,
      });
      break;
    }

    default:
      sendTo(ws, { type: 'error', message: `Unknown message type: ${msg.type}` });
  }
}

function sendTo(ws, data) {
  if (ws.readyState === 1) ws.send(JSON.stringify(data));
}

// ---------------------------------------------------------------------------
// Logging helper
// ---------------------------------------------------------------------------
function log(tag, message) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] [${tag}] ${message}`);
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------
server.listen(PORT, HOST, () => {
  log('server', `MyMeet server running at http://${HOST}:${PORT}`);
  log('server', `WebSocket signaling ready`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  log('server', 'SIGTERM received – shutting down');
  wss.close();
  server.close(() => process.exit(0));
});

module.exports = { app, server, wss };
