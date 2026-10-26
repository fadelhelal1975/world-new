// Offline messenger on top of the hub mailbox (hub/hub.py: msg, ack, getkey, pubkey). Shared by the desktop and phone apps.
// Everything is encrypted on the device (e2e.js); the hub only holds ciphertext until it is delivered.
// Dependencies are injected so it can be unit-tested in Node with a fake hub client: node app/tests/test_msg.js
const PLMsg = (() => {
  const SEND_TIMEOUT = 10000;   // no "stored" answer from the hub within this time -> failed (e.g. an older hub without messages)
  const KEY_TIMEOUT = 6000;

  // deps: { chat (PLChat), e2e (PLE2E), getKey(), setKey(k), getAcct(), pins, isBlocked(id), allowFrom(id), nameOf(id),
  //         onChange(convId), onIncoming(convId, fromId, text), onKeyChange(id), now() }
  function create(d) {
    const store = d.store, now = d.now || Date.now;
    const keys = new Map();      // peer id -> public key (memory)
    const waiting = new Map();   // peer id -> [resolve]
    const timers = new Map();    // mid -> timer
    let client = null, mine = null, queue = Promise.resolve();

    async function myKey() {
      if (mine) return mine;
      let k = d.getKey(); if (!d.e2e.isPub(k && k.pub) || !k.d) { k = await d.e2e.generate(); d.setKey(k); }
      return (mine = k);
    }
    function randomId() { const a = new Uint8Array(12); globalThis.crypto.getRandomValues(a); return Array.from(a, (x) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"[x % 64]).join(""); }
    const changed = (id) => { try { d.onChange && d.onChange(id); } catch (e) {} };

    function peerKey(id, fresh) {
      if (!fresh && keys.has(id)) return Promise.resolve(keys.get(id));
      if (!client || !client.ready) return Promise.resolve(null);
      return new Promise((res) => {
        const list = waiting.get(id) || []; list.push(res); waiting.set(id, list);
        if (list.length === 1) client.send({ t: "getkey", id });
        setTimeout(() => { const l = waiting.get(id); if (l && l.includes(res)) { waiting.set(id, l.filter((x) => x !== res)); res(null); } }, KEY_TIMEOUT);
      });
    }
    function onKey(m) {
      const key = d.e2e.isPub(m.key) ? m.key : null;
      if (key) {
        const st = d.pins.check(m.id, key);
        if (st === "changed" && d.onKeyChange) { try { d.onKeyChange(m.id); } catch (e) {} }
        if (st !== "same") d.pins.set(m.id, key);
        keys.set(m.id, key);
      }
      const l = waiting.get(m.id) || []; waiting.delete(m.id); l.forEach((r) => r(key));
    }

    function fail(convId, mid) { clearTimeout(timers.get(mid)); timers.delete(mid); store.setState(mid, "failed"); changed(convId); return false; }
    // Encrypt and hand one stored outgoing message to the hub.
    async function transmit(convId, peerId, mid, text) {
      if (!client || !client.ready) return fail(convId, mid);
      const key = await peerKey(peerId);
      if (!key) return fail(convId, mid);               // the person never opened the app with this version: no key to encrypt to
      const acct = d.getAcct(); if (!acct) return fail(convId, mid);
      const ct = await d.e2e.seal(await myKey(), key, acct.id, peerId, { t: text, at: now() });
      if (!client.send({ t: "msg", to: peerId, mid, ct })) return fail(convId, mid);
      clearTimeout(timers.get(mid));
      timers.set(mid, setTimeout(() => { const c = store.get(convId), m = c && c.msgs.find((x) => x.mid === mid); if (m && m.st === "sending") fail(convId, mid); }, SEND_TIMEOUT));
      return true;
    }
    async function send(peerId, raw, peerName) {
      const text = d.chat.clean(raw); if (!text) return null;
      const convId = store.create({ peer: peerName || d.nameOf(peerId) || "", peerId, kind: "chat" });
      const mid = randomId();
      store.add(convId, true, text, { mid, st: "sending" }); changed(convId);
      await transmit(convId, peerId, mid, text).catch(() => fail(convId, mid));
      return { convId, mid };
    }
    async function retry(convId, mid) {
      const c = store.get(convId), m = c && c.msgs.find((x) => x.mid === mid && x.me);
      if (!m) return false;
      m.st = "sending"; store.setState(mid, "sending"); changed(convId);
      return transmit(convId, c.peerId, mid, m.text).catch(() => fail(convId, mid));
    }

    function ack(mid) { if (client) client.send({ t: "ack", mids: [mid] }); }
    function onMsg(m) {
      queue = queue.then(async () => {
        const from = String(m.from || ""), mid = String(m.mid || "");
        if (!/^\d{9}$/.test(from) || !/^[A-Za-z0-9_-]{8,40}$/.test(mid) || typeof m.ct !== "string") return;
        if (store.hasMid(mid)) return ack(mid);
        if (d.isBlocked(from) || !d.allowFrom(from)) return ack(mid);
        const acct = d.getAcct(); if (!acct) return;
        let obj = null, key = await peerKey(from);
        if (key) obj = await d.e2e.open(await myKey(), key, from, acct.id, m.ct);
        if (!obj) { key = await peerKey(from, true); if (key) obj = await d.e2e.open(await myKey(), key, from, acct.id, m.ct); }   // the sender may have a new key
        ack(mid);                                          // undecryptable mail is dropped, never redelivered forever
        const text = obj && typeof obj.t === "string" ? d.chat.clean(obj.t) : "";
        if (!text) return;
        const at = Math.min(now(), Math.round(Number(m.ts) * 1000) || now());
        const convId = store.create({ peer: d.nameOf(from) || String(m.name || ""), peerId: from, kind: "chat" });
        store.add(convId, false, text, { mid, at, unread: true });
        changed(convId);
        if (d.onIncoming) d.onIncoming(convId, from, text);
      }).catch(() => {});
    }
    function onState(m) {
      if (!m || !m.mid) return;
      clearTimeout(timers.get(m.mid)); timers.delete(m.mid);
      const st = { sent: "sent", delivered: "delivered" }[m.state] || "failed";
      const c = store.setState(m.mid, st);
      if (c) changed(c.id);
    }
    async function publish() { try { const k = await myKey(); if (client) client.send({ t: "pubkey", key: k.pub }); } catch (e) {} }

    return {
      attach(c) {
        client = c; keys.clear();
        c.on("ready", () => { publish(); });
        c.on("key", onKey); c.on("msg", onMsg); c.on("msg-state", onState);
        if (c.ready) publish();
      },
      detach() { client = null; },
      send, retry, publish,
      peerKey,
      // Safety number for this contact (digits both people can compare), or null while the key is unknown.
      async safety(peerId) { const k = await peerKey(peerId); return k ? d.e2e.fingerprint((await myKey()).pub, k) : null; },
    };
  }
  return { create };
})();
if (typeof module !== "undefined") module.exports = PLMsg;
