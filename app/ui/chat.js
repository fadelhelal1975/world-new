// Text chat: pure logic (no DOM, no WebRTC) so it can be unit-tested in Node: node app/tests/test_chat.js
// Messages travel over the WebRTC data channel during a call, and as end-to-end encrypted mail through the hub otherwise (msg.js);
// this module validates them and keeps the local archive: one conversation per contact, one per support session.
const PLChat = (() => {
  const MAX_LEN = 2000;          // characters per message
  const MAX_MSGS = 500;          // messages kept per conversation
  const MAX_CONVS = 60;          // conversations kept in the archive
  const KEY = "pl_chats";
  const QUICK = ["انتظر لحظة", "اضغط هنا", "تم", "لا أرى الشاشة", "لا أسمعك", "أعد المحاولة", "نعم", "لا", "شكراً"];

  // Plain text only: drop control characters (keep newline/tab), trim, cap the length.
  function clean(t) {
    if (typeof t !== "string") return "";
    return t.replace(/[\u0000-\u0008\u000B-\u001F\u007F‎‏‪-‮⁦-⁩]/g, "").trim().slice(0, MAX_LEN);
  }
  // A chat packet from the peer -> its text, or null when it is not a well-formed message.
  // `channel` is the data channel it arrived on; anything that came through the signaling relay has none and is refused.
  function parseIncoming(m, channel) {
    if (!channel || !m || m.k !== "chat") return null;
    const text = clean(m.text);
    return text || null;
  }
  // Sliding-window rate limit: at most `max` events per `ms`.
  function limiter(max, ms, now = Date.now) {
    const hits = [];
    return { allow() {
      const t = now();
      while (hits.length && t - hits[0] >= ms) hits.shift();
      if (hits.length >= max) return false;
      hits.push(t); return true;
    } };
  }

  // Archive on top of any Storage-like object. Conversations are created on the first message, never empty.
  function store(storage) {
    let db = null;
    const load = () => {
      if (db) return db;
      try { const v = JSON.parse(storage.getItem(KEY)); db = Array.isArray(v) ? v.filter((c) => c && c.id && Array.isArray(c.msgs)) : []; } catch (e) { db = []; }
      return db;
    };
    const save = () => { try { storage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* storage full or blocked: keep working in memory */ } };
    const find = (id) => load().find((c) => c.id === id) || null;
    const peerConv = (peerId) => (peerId ? load().find((c) => c.peerId === peerId && c.kind !== "support") || null : null);
    return {
      // Returns the id of a conversation. A contact (peerId) always has exactly one, shared by calls and messages;
      // a support session gets its own. It is stored once it has a message.
      create(meta = {}) {
        const peerId = String(meta.peerId || "").slice(0, 20);
        const kind = meta.kind === "support" ? "support" : meta.kind === "chat" ? "chat" : "call";
        const old = kind === "support" ? null : peerConv(peerId);
        if (old) { if (meta.peer) old.peer = String(meta.peer).slice(0, 60); return old.id; }
        const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        load().push({ id, peer: String(meta.peer || "").slice(0, 60), peerId, kind, at: Date.now(), msgs: [], stats: null, unread: 0 });
        return id;
      },
      // extra: { mid, st (sending|sent|delivered|failed), unread, at }
      add(id, me, text, extra = {}) {
        const c = find(id), t = clean(text);
        if (!c || !t) return null;
        const m = { me: !!me, text: t, at: Number(extra.at) || Date.now() };
        if (extra.mid) m.mid = String(extra.mid).slice(0, 40);
        if (extra.st) m.st = extra.st;
        c.msgs.push(m);
        if (c.msgs.length > MAX_MSGS) c.msgs.splice(0, c.msgs.length - MAX_MSGS);
        c.last = m.at;
        if (extra.unread && !me) c.unread = (c.unread || 0) + 1;
        const withMsgs = load().filter((x) => x.msgs.length);
        if (withMsgs.length > MAX_CONVS) { withMsgs.sort((a, b) => (a.last || a.at) - (b.last || b.at)); db = load().filter((x) => x === c || withMsgs.slice(withMsgs.length - MAX_CONVS).includes(x)); }
        save(); return m;
      },
      // Panic: forget what was said since `t` (this session) without touching older history with the same contact.
      dropSince(id, t) { const c = find(id); if (!c) return; c.msgs = c.msgs.filter((m) => m.at < t); c.unread = 0; if (!c.msgs.length) db = load().filter((x) => x !== c); save(); },
      hasMid(mid) { return !!mid && load().some((c) => c.msgs.some((m) => m.mid === mid)); },
      // Delivery state of an outgoing message; never goes backwards (delivered stays delivered). -> conversation or null
      setState(mid, st) {
        const rank = { failed: 0, sending: 1, sent: 2, delivered: 3 };
        for (const c of load()) { const m = c.msgs.find((x) => x.mid === mid && x.me); if (m) { if ((rank[st] ?? 0) >= (rank[m.st] ?? 0) || m.st === "failed" || (st === "failed" && m.st === "sending")) { m.st = st; save(); } return c; } }
        return null;
      },
      setStats(id, stats) { const c = find(id); if (c) { c.stats = stats; save(); } },
      markRead(id) { const c = find(id); if (c && c.unread) { c.unread = 0; save(); } },
      unreadOf(id) { const c = find(id); return c ? c.unread || 0 : 0; },
      unreadTotal() { return load().reduce((a, c) => a + (c.unread || 0), 0); },
      get: find,
      byPeer: peerConv,
      // Newest first, only conversations that have messages.
      list() { return load().map((c, i) => [c, i]).filter(([c]) => c.msgs.length).sort((a, b) => ((b[0].last || b[0].at) - (a[0].last || a[0].at)) || b[1] - a[1]).map(([c]) => c); },
      remove(id) { db = load().filter((c) => c.id !== id); save(); },
      clear() { db = []; try { storage.removeItem(KEY); } catch (e) {} },
      count() { return load().filter((c) => c.msgs.length).length; },
    };
  }
  return { MAX_LEN, MAX_MSGS, MAX_CONVS, KEY, QUICK, clean, parseIncoming, limiter, store };
})();
if (typeof module !== "undefined") module.exports = PLChat;
