const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const { WebSocketServer } = require('ws');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory store (replace with DB for multi-instance persistence)
const usersState = new Map();
const waitingQueue = []; // { userId, region, interests, joinedAt, roomId }
const rooms = new Map(); // roomId -> { id, users: [u1, u2], meta: {}, messages: [] }
const userCurrentRoom = new Map(); // userId -> roomId
const reports = [];
const adminThreads = {
  guest_default: [
    {
      id: 'w1',
      from: 'admin',
      text: 'أهلاً بك في Libya Chat، اكتب رسالتك هنا وسيرد عليك الأدمن.',
      time: nowTime()
    }
  ]
};

function nowTime() {
  return new Date().toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' });
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function cleanupQueueUser(userId) {
  for (let i = waitingQueue.length - 1; i >= 0; i--) {
    if (waitingQueue[i].userId === userId) waitingQueue.splice(i, 1);
  }
}

function overlapCount(a = [], b = []) {
  const setB = new Set(b);
  return a.filter(x => setB.has(x)).length;
}

function leaveRoom(userId, specificRoomId) {
  const rid = specificRoomId || userCurrentRoom.get(userId);
  cleanupQueueUser(userId);
  if (!rid) return;
  const room = rooms.get(rid);
  if (room) {
    room.users = room.users.filter(u => u !== userId);
    if (room.users.length === 0) rooms.delete(rid);
  }
  if (userCurrentRoom.get(userId) === rid) {
    userCurrentRoom.delete(userId);
  }
}

app.get('/health', (_req, res) => {
  res.json({ ok: true, onlineRooms: rooms.size, waiting: waitingQueue.length });
});

app.get('/api/state', (req, res) => {
  const userId = String(req.query.userId || 'guest_default');
  const saved = usersState.get(userId) || {};
  res.json({
    friends: saved.friends || [],
    rolesByPeer: saved.rolesByPeer || {},
    reports: saved.isAdmin ? reports : (saved.reports || []),
    adminThreads,
    unreadForUser: saved.unreadForUser || 0
  });
});

app.post('/api/state', (req, res) => {
  const body = req.body || {};
  const userId = String(body.userId || 'guest_default');
  const prev = usersState.get(userId) || {};
  usersState.set(userId, {
    ...prev,
    isAdmin: !!body.isAdmin,
    region: body.region || prev.region || 'ليبيا',
    interests: Array.isArray(body.interests) ? body.interests : (prev.interests || []),
    friends: Array.isArray(body.friends) ? body.friends : (prev.friends || []),
    rolesByPeer: body.rolesByPeer && typeof body.rolesByPeer === 'object' ? body.rolesByPeer : (prev.rolesByPeer || {}),
    reports: Array.isArray(body.reports) ? body.reports : (prev.reports || []),
    unreadForUser: typeof prev.unreadForUser === 'number' ? prev.unreadForUser : 0
  });
  if (body.adminThreads && typeof body.adminThreads === 'object') {
    for (const [tid, msgs] of Object.entries(body.adminThreads)) {
      if (Array.isArray(msgs) && msgs.length > 0) {
        adminThreads[tid] = msgs;
      }
    }
  }
  res.json({ ok: true });
});

app.post('/api/match/join', (req, res) => {
  const body = req.body || {};
  const userId = String(body.userId || makeId('u'));
  const region = String(body.region || 'ليبيا');
  const interests = Array.isArray(body.interests) ? body.interests : [];

  leaveRoom(userId);

  // Priority: 1) highest interest overlap, 2) same region, 3) FIFO
  let bestIdx = -1;
  let bestScore = -1;
  for (let i = 0; i < waitingQueue.length; i++) {
    const candidate = waitingQueue[i];
    if (candidate.userId === userId) continue;
    const shared = overlapCount(interests, candidate.interests);
    const sameRegion = candidate.region === region ? 1 : 0;
    const score = shared * 100 + sameRegion * 10 - i * 0.01;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx >= 0) {
    const peer = waitingQueue.splice(bestIdx, 1)[0];
    const roomId = makeId('room');
    const room = {
      id: roomId,
      users: [userId, peer.userId],
      meta: {
        [userId]: { region, interests },
        [peer.userId]: { region: peer.region, interests: peer.interests }
      },
      messages: []
    };
    rooms.set(roomId, room);
    userCurrentRoom.set(userId, roomId);
    userCurrentRoom.set(peer.userId, roomId);

    const matchedByInterest = overlapCount(interests, peer.interests) > 0;
    return res.json({
      matched: true,
      roomId,
      peerId: peer.userId,
      peerCity: peer.region,
      matchedByInterest
    });
  }

  const roomId = makeId('room');
  rooms.set(roomId, {
    id: roomId,
    users: [userId],
    meta: { [userId]: { region, interests } },
    messages: []
  });
  userCurrentRoom.set(userId, roomId);
  waitingQueue.push({ userId, region, interests, joinedAt: Date.now(), roomId });

  return res.json({
    matched: false,
    roomId,
    peerId: null,
    matchedByInterest: false
  });
});

app.post('/api/match/leave', (req, res) => {
  const body = req.body || {};
  leaveRoom(String(body.userId || ''), body.roomId ? String(body.roomId) : null);
  res.json({ ok: true });
});

app.get('/api/chat/messages', (req, res) => {
  const userId = String(req.query.userId || '');
  const roomId = String(req.query.roomId || userCurrentRoom.get(userId) || '');
  const room = rooms.get(roomId);
  if (!room) {
    return res.json({ roomId: null, peerId: null, messages: [] });
  }
  const peerId = room.users.find(u => u !== userId) || null;
  const peerCity = peerId && room.meta[peerId] ? room.meta[peerId].region : 'ليبيا';
  res.json({
    roomId: room.id,
    peerId,
    peerCity,
    messages: room.messages
  });
});

app.post('/api/chat/message', (req, res) => {
  const body = req.body || {};
  const fromUserId = String(body.fromUserId || '');
  const text = String(body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Empty message' });

  const roomId = String(body.roomId || userCurrentRoom.get(fromUserId) || '');
  const room = rooms.get(roomId);
  if (!room) return res.status(404).json({ error: 'Room not found' });

  const msg = {
    id: makeId('msg'),
    fromUserId,
    text,
    time: nowTime()
  };
  room.messages.push(msg);

  // Broadcast via WebSocket if connected
  wss.clients.forEach(client => {
    if (client.readyState === 1 && client.roomId === room.id) {
      client.send(JSON.stringify({ type: 'chat:message', roomId: room.id, message: msg }));
    }
  });

  res.json({ ok: true, message: msg });
});

app.post('/api/reports', (req, res) => {
  const body = req.body || {};
  const rep = body.report || {};
  const item = {
    id: rep.id || makeId('rep'),
    reporterId: String(body.reporterId || 'guest_default'),
    msgId: rep.msgId || '',
    text: String(rep.text || ''),
    reason: String(rep.reason || 'إساءة'),
    note: String(rep.note || ''),
    time: rep.time || nowTime(),
    status: 'pending'
  };
  reports.unshift(item);
  res.json({ ok: true, report: item });
});

app.post('/api/admin-chat/message', (req, res) => {
  const body = req.body || {};
  const threadId = String(body.threadId || 'guest_default');
  const from = body.from === 'admin' ? 'admin' : 'user';
  const text = String(body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Empty message' });

  if (!adminThreads[threadId]) adminThreads[threadId] = [];
  const msg = { id: makeId('adm'), from, text, time: nowTime() };
  adminThreads[threadId].push(msg);

  if (from === 'admin') {
    const st = usersState.get(threadId) || {};
    st.unreadForUser = (st.unreadForUser || 0) + 1;
    usersState.set(threadId, st);
  }

  res.json({ ok: true, message: msg });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    try {
      const data = JSON.parse(String(raw));
      if (data.type === 'join_room' && data.roomId) {
        ws.roomId = String(data.roomId);
      }
    } catch {}
  });
});

server.listen(PORT, () => {
  console.log(`Libya Chat server running on port ${PORT}`);
});
