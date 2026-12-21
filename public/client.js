(function () {
  const API_BASE = (
    window.LIBYA_CHAT_API ||
    (window.location.protocol.startsWith('http') ? window.location.origin : '')
  ).replace(/\/+$/, '');

  function getWsUrl(roomId) {
    if (!API_BASE) return '';
    const wsBase = API_BASE.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return roomId ? `${wsBase}?roomId=${encodeURIComponent(roomId)}` : wsBase;
  }

  window.LibyaChatClient = {
    apiBase: API_BASE,
    connectRoomSocket(roomId, onMessage) {
      const url = getWsUrl(roomId);
      if (!url || typeof WebSocket === 'undefined') return null;
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ type: 'join_room', roomId }));
      });
      ws.addEventListener('message', (ev) => {
        try {
          const data = JSON.parse(String(ev.data));
          if (typeof onMessage === 'function') onMessage(data);
        } catch {}
      });
      return ws;
    }
  };
})();
