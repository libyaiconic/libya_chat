const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const waitingQueue = [];
const rooms = new Map();
const userRoomMap = new Map();
const userStateMap = new Map();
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
const reportsStore = [];

function nowTime() {
  return new Date().toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' });
}

function removeFromQueue(userId) {
  const idx = waitingQueue.findIndex((u) => u.userId === userId);
  if (idx !== -1) waitingQueue.splice(idx, 1);
}

function scoreMatch(a, b) {
  let score = 0;
  if (a.region && b.region && a.region === b.region) score += 2;
  const setA = new Set(a.interests || []);
  const shared = (b.interests || []).filter((x) => setA.has(x));
  score += shared.length * 3;
  return { score, sharedCount: shared.length };
}

function leaveRoom(userId, targetRoomId) {
  const roomId = targetRoomId || userRoomMap.get(userId);
  if (!roomId) return;
  const room = rooms.get(roomId);
  if (room) {
    room.closedBy = userId;
    room.closedAt = Date.now();
    room.users = room.users.filter((id) => id !== userId);
    if (room.users.length === 0) {
      setTimeout(() => {
        const cur = rooms.get(roomId);
        if (cur && cur.users.length === 0) rooms.delete(roomId);
      }, 15000);
    }
  }
  if (userRoomMap.get(userId) === roomId) {
    userRoomMap.delete(userId);
  }
}

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    waiting: waitingQueue.length,
    activeRooms: rooms.size,
    reports: reportsStore.length
  });
});

app.post('/api/match/join', (req, res) => {
  const userId = String(req.body?.userId || '').trim();
  if (!userId) return res.status(400).json({ ok: false, error: 'userId required' });

  const region = String(req.body?.region || 'ليبيا');
  const interests = Array.isArray(req.body?.interests) ? req.body.interests : [];

  leaveRoom(userId);
  removeFromQueue(userId);

  const candidate = { userId, region, interests, joinedAt: Date.now() };

  let bestIndex = -1;
  let bestMeta = { score: -1, sharedCount: 0 };

  for (let i = 0; i < waitingQueue.length; i++) {
    const entry = waitingQueue[i];
    if (entry.userId === userId) continue;
    const meta = scoreMatch(candidate, entry);
    if (meta.score > bestMeta.score) {
      bestMeta = meta;
      bestIndex = i;
    }
  }

  if (bestIndex !== -1) {
    const partner = waitingQueue.splice(bestIndex, 1)[0];
    const roomId = 'room_' + crypto.randomBytes(6).toString('hex');
    const room = {
      id: roomId,
      users: [userId, partner.userId],
      metaByUser: {
        [userId]: { region, interests },
        [partner.userId]: { region: partner.region, interests: partner.interests }
      },
      messages: []
    };
    rooms.set(roomId, room);
    userRoomMap.set(userId, roomId);
    userRoomMap.set(partner.userId, roomId);

    return res.json({
      ok: true,
      matched: true,
      roomId,
      peerId: partner.userId,
      peerCity: partner.region,
      matchedByInterest: bestMeta.sharedCount > 0
    });
  }

  waitingQueue.push(candidate);
  return res.json({
    ok: true,
    matched: false,
    roomId: null,
    waiting: waitingQueue.length
  });
});

app.post('/api/match/leave', (req, res) => {
  const userId = String(req.body?.userId || '').trim();
  const roomId = req.body?.roomId || userRoomMap.get(userId);
  const reason = req.body?.reason === 'next' ? 'next' : 'left';
  if (roomId && rooms.has(roomId)) {
    rooms.get(roomId).closedReason = reason;
  }
  if (userId) {
    removeFromQueue(userId);
    leaveRoom(userId, roomId);
  }
  res.json({ ok: true });
});

app.post('/api/chat/message', (req, res) => {
  const userId = String(req.body?.fromUserId || '').trim();
  const text = String(req.body?.text || '').trim();
  const roomId = req.body?.roomId || userRoomMap.get(userId);

  if (!userId || !text) return res.status(400).json({ ok: false, error: 'invalid payload' });
  if (!roomId || !rooms.has(roomId)) {
    return res.json({ ok: false, error: 'room_not_ready' });
  }

  const room = rooms.get(roomId);
  const msg = {
    id: 'msg_' + crypto.randomBytes(5).toString('hex'),
    fromUserId: userId,
    text,
    time: nowTime()
  };
  room.messages.push(msg);
  if (room.messages.length > 200) room.messages.shift();

  res.json({ ok: true, roomId, message: msg });
});

app.get('/api/chat/messages', (req, res) => {
  const userId = String(req.query?.userId || '').trim();
  const roomId = String(req.query?.roomId || userRoomMap.get(userId) || '').trim();

  if (!roomId || !rooms.has(roomId)) {
    return res.json({ ok: true, roomId: null, peerId: null, peerLeft: true, leftReason: 'left', messages: [] });
  }

  const room = rooms.get(roomId);
  const peerId = room.users.find((id) => id !== userId) || null;
  const peerCity = peerId ? room.metaByUser[peerId]?.region || 'ليبيا' : null;
  const peerLeft = !peerId || (room.closedBy && room.closedBy !== userId);

  res.json({
    ok: true,
    roomId,
    peerId,
    peerCity,
    peerLeft,
    leftReason: room.closedReason || 'left',
    messages: room.messages
  });
});

app.get('/api/state', (req, res) => {
  const userId = String(req.query?.userId || 'guest_default');
  const saved = userStateMap.get(userId) || {};
  res.json({
    friends: saved.friends || [],
    rolesByPeer: saved.rolesByPeer || {},
    reports: reportsStore,
    adminThreads,
    unreadForUser: saved.unreadForUser || 0
  });
});

app.post('/api/state', (req, res) => {
  const userId = String(req.body?.userId || 'guest_default');
  const prev = userStateMap.get(userId) || {};
  userStateMap.set(userId, {
    friends: Array.isArray(req.body?.friends) ? req.body.friends : prev.friends || [],
    rolesByPeer: req.body?.rolesByPeer || prev.rolesByPeer || {},
    region: req.body?.region || prev.region || 'ليبيا',
    interests: Array.isArray(req.body?.interests) ? req.body.interests : prev.interests || [],
    unreadForUser: prev.unreadForUser || 0
  });
  res.json({ ok: true });
});

app.post('/api/admin-chat/message', (req, res) => {
  const threadId = String(req.body?.threadId || 'guest_default');
  const from = req.body?.from === 'admin' ? 'admin' : 'user';
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ ok: false });

  if (!adminThreads[threadId]) adminThreads[threadId] = [];
  adminThreads[threadId].push({
    id: 'a_' + crypto.randomBytes(5).toString('hex'),
    from,
    text,
    time: nowTime()
  });

  if (from === 'admin') {
    const prev = userStateMap.get(threadId) || {};
    userStateMap.set(threadId, { ...prev, unreadForUser: (prev.unreadForUser || 0) + 1 });
  }

  res.json({ ok: true });
});

app.post('/api/reports', (req, res) => {
  const report = req.body?.report;
  if (report && report.id) {
    reportsStore.unshift({
      ...report,
      reporterId: req.body?.reporterId || 'guest_default',
      status: report.status || 'pending'
    });
  }
  res.json({ ok: true });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Libya Chat server running on port ${PORT}`);
});
