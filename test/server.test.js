/**
 * server.test.js – Basic tests for the MyMeet server
 *
 * Uses Node.js built-in test runner (--test).
 * Run with: npm test
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { WebSocket } = require('ws');

// Start the server on a random port for testing
let server;
let PORT;
let BASE_URL;
const allConnections = []; // track for cleanup

before(async () => {
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';

  const mod = require('../server');
  server = mod.server;

  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      PORT = server.address().port;
      BASE_URL = `http://127.0.0.1:${PORT}`;
      resolve();
    });
  });
});

after(async () => {
  // Close all open WebSocket connections first
  for (const ws of allConnections) {
    try { ws.close(); } catch {}
  }
  await new Promise((resolve) => {
    if (server) server.close(() => resolve());
    else resolve();
  });
});

// Helper: make HTTP request
function httpGet(path) {
  return new Promise((resolve, reject) => {
    http.get(`${BASE_URL}${path}`, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

// Helper: open WebSocket and wait for open
function openWS() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    allConnections.push(ws);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

// Helper: send JSON message and wait for one response
function sendAndReceive(ws, msg) {
  return new Promise((resolve, reject) => {
    const handler = (data) => {
      ws.removeListener('message', handler);
      resolve(JSON.parse(data.toString()));
    };
    ws.on('message', handler);
    ws.send(JSON.stringify(msg));
    setTimeout(() => {
      ws.removeListener('message', handler);
      reject(new Error('Timeout waiting for response'));
    }, 3000);
  });
}

// =========================================================================
// Tests
// =========================================================================

describe('HTTP Endpoints', () => {
  it('GET /health returns { status: "ok" }', async () => {
    const res = await httpGet('/health');
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.status, 'ok');
  });

  it('GET / returns HTML (index page)', async () => {
    const res = await httpGet('/');
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('MyMeet'));
  });

  it('GET /room/test123 returns HTML (room page)', async () => {
    const res = await httpGet('/room/test123');
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('اتاق جلسه'));
  });
});

describe('WebSocket – Connection', () => {
  it('can establish a WebSocket connection', async () => {
    const ws = await openWS();
    assert.equal(ws.readyState, WebSocket.OPEN);
    ws.close();
  });
});

describe('WebSocket – Room Management', () => {
  it('create-room returns room-created with roomId', async () => {
    const ws = await openWS();
    const res = await sendAndReceive(ws, { type: 'create-room', userId: 'test-user-1' });
    assert.equal(res.type, 'room-created');
    assert.ok(res.roomId, 'roomId should be defined');
    assert.ok(res.users.includes('test-user-1'));
    ws.close();
  });

  it('join-room returns room-joined with user list', async () => {
    const ws1 = await openWS();
    const createRes = await sendAndReceive(ws1, { type: 'create-room', userId: 'host' });
    const roomId = createRes.roomId;

    const ws2 = await openWS();
    const joinRes = await sendAndReceive(ws2, { type: 'join-room', roomId, userId: 'guest' });
    assert.equal(joinRes.type, 'room-joined');
    assert.equal(joinRes.roomId, roomId);
    assert.ok(joinRes.users.includes('host'));
    assert.ok(joinRes.users.includes('guest'));

    ws1.close();
    ws2.close();
  });

  it('joining user triggers user-joined notification to existing users', async () => {
    const ws1 = await openWS();
    const createRes = await sendAndReceive(ws1, { type: 'create-room', userId: 'alice' });
    const roomId = createRes.roomId;

    const notifPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout')), 3000);
      ws1.on('message', function handler(data) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'user-joined') {
          clearTimeout(timer);
          ws1.removeListener('message', handler);
          resolve(msg);
        }
      });
    });

    const ws2 = await openWS();
    await sendAndReceive(ws2, { type: 'join-room', roomId, userId: 'bob' });

    const notif = await notifPromise;
    assert.equal(notif.type, 'user-joined');
    assert.equal(notif.userId, 'bob');

    ws1.close();
    ws2.close();
  });

  it('leaving room triggers user-left notification', async () => {
    const ws1 = await openWS();
    const createRes = await sendAndReceive(ws1, { type: 'create-room', userId: 'charlie' });
    const roomId = createRes.roomId;

    const ws2 = await openWS();
    await sendAndReceive(ws2, { type: 'join-room', roomId, userId: 'dave' });

    const leavePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout')), 3000);
      ws1.on('message', function handler(data) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'user-left') {
          clearTimeout(timer);
          ws1.removeListener('message', handler);
          resolve(msg);
        }
      });
    });

    ws2.send(JSON.stringify({ type: 'leave-room' }));
    const leaveNotif = await leavePromise;
    assert.equal(leaveNotif.type, 'user-left');
    assert.equal(leaveNotif.userId, 'dave');

    ws1.close();
    ws2.close();
  });

  it('invalid JSON is rejected with error', async () => {
    const ws = await openWS();
    const errRes = await new Promise((resolve) => {
      ws.on('message', (data) => resolve(JSON.parse(data.toString())));
      ws.send('not json');
    });
    assert.equal(errRes.type, 'error');
    assert.equal(errRes.message, 'Invalid JSON');
    ws.close();
  });

  it('missing message type returns error', async () => {
    const ws = await openWS();
    const errRes = await sendAndReceive(ws, { hello: 'world' });
    assert.equal(errRes.type, 'error');
    assert.equal(errRes.message, 'Missing message type');
    ws.close();
  });

  it('unknown message type returns error', async () => {
    const ws = await openWS();
    const errRes = await sendAndReceive(ws, { type: 'nonexistent-action' });
    assert.equal(errRes.type, 'error');
    assert.ok(errRes.message.includes('Unknown message type'));
    ws.close();
  });

  it('join-room with invalid roomId returns error', async () => {
    const ws = await openWS();
    const errRes = await sendAndReceive(ws, { type: 'join-room', roomId: '' });
    assert.equal(errRes.type, 'error');
    assert.equal(errRes.message, 'Invalid room ID');
    ws.close();
  });
});

describe('WebSocket – Signaling', () => {
  it('offer is relayed to the target user', async () => {
    const ws1 = await openWS();
    const createRes = await sendAndReceive(ws1, { type: 'create-room', userId: 'sig-host' });
    const roomId = createRes.roomId;

    const ws2 = await openWS();
    await sendAndReceive(ws2, { type: 'join-room', roomId, userId: 'sig-guest' });

    const offerPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout')), 3000);
      ws1.on('message', function handler(data) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'offer') {
          clearTimeout(timer);
          ws1.removeListener('message', handler);
          resolve(msg);
        }
      });
    });

    ws2.send(JSON.stringify({
      type: 'offer',
      target: 'sig-host',
      data: { sdp: 'fake-sdp', type: 'offer' },
    }));

    const offer = await offerPromise;
    assert.equal(offer.type, 'offer');
    assert.equal(offer.from, 'sig-guest');
    assert.deepEqual(offer.data, { sdp: 'fake-sdp', type: 'offer' });

    ws1.close();
    ws2.close();
  });

  it('answer is relayed to the target user', async () => {
    const ws1 = await openWS();
    const createRes = await sendAndReceive(ws1, { type: 'create-room', userId: 'ans-host' });
    const roomId = createRes.roomId;

    const ws2 = await openWS();
    await sendAndReceive(ws2, { type: 'join-room', roomId, userId: 'ans-guest' });

    const answerPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout')), 3000);
      ws1.on('message', function handler(data) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'answer') {
          clearTimeout(timer);
          ws1.removeListener('message', handler);
          resolve(msg);
        }
      });
    });

    ws2.send(JSON.stringify({
      type: 'answer',
      target: 'ans-host',
      data: { sdp: 'fake-answer', type: 'answer' },
    }));

    const answer = await answerPromise;
    assert.equal(answer.type, 'answer');
    assert.equal(answer.from, 'ans-guest');

    ws1.close();
    ws2.close();
  });

  it('ice-candidate is relayed to the target user', async () => {
    const ws1 = await openWS();
    const createRes = await sendAndReceive(ws1, { type: 'create-room', userId: 'ice-host' });
    const roomId = createRes.roomId;

    const ws2 = await openWS();
    await sendAndReceive(ws2, { type: 'join-room', roomId, userId: 'ice-guest' });

    const icePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout')), 3000);
      ws1.on('message', function handler(data) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ice-candidate') {
          clearTimeout(timer);
          ws1.removeListener('message', handler);
          resolve(msg);
        }
      });
    });

    const fakeCandidate = { candidate: 'candidate:1234', sdpMid: '0', sdpMLineIndex: 0 };
    ws2.send(JSON.stringify({
      type: 'ice-candidate',
      target: 'ice-host',
      data: fakeCandidate,
    }));

    const ice = await icePromise;
    assert.equal(ice.type, 'ice-candidate');
    assert.equal(ice.from, 'ice-guest');
    assert.deepEqual(ice.data, fakeCandidate);

    ws1.close();
    ws2.close();
  });

  it('signaling without being in a room returns error', async () => {
    const ws = await openWS();
    const errRes = await sendAndReceive(ws, {
      type: 'offer',
      target: 'someone',
      data: { sdp: 'x' },
    });
    assert.equal(errRes.type, 'error');
    assert.equal(errRes.message, 'Not in a room');
    ws.close();
  });
});
