// Unit tests for e2e.js (encryption) and msg.js (offline messenger) with a fake hub. Run: node app/tests/test_msg.js
const assert = require("assert");
const E = require("../ui/e2e.js"), C = require("../ui/chat.js"), M = require("../ui/msg.js");
let n = 0; const ok = (c, name) => { assert.ok(c, name); console.log("PASS " + name); n++; };
const mem = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor(hub, id) { this.hub = hub; this.id = id; this.h = {}; this.ready = false; this.sent = []; }
  on(ev, f) { (this.h[ev] ||= []).push(f); return this; }
  emit(ev, m) { (this.h[ev] || []).forEach((f) => f(m)); }
  send(m) { this.sent.push(m); this.hub.route(this, m); return true; }
}
class Hub {   // the same rules as hub/hub.py, in memory
  constructor() { this.clients = {}; this.keys = {}; this.inbox = []; this.dropState = false; }
  connect(c) { this.clients[c.id] = c; c.ready = true; c.emit("ready", { t: "ready" }); for (const x of this.inbox.filter((i) => i.to === c.id)) c.emit("msg", { t: "msg", from: x.from, name: "N" + x.from, mid: x.mid, ct: x.ct, ts: Date.now() / 1000 }); }
  disconnect(c) { c.ready = false; delete this.clients[c.id]; }
  route(c, m) {
    queueMicrotask(() => {
      if (m.t === "pubkey") this.keys[c.id] = m.key;
      else if (m.t === "getkey") c.emit("key", { t: "key", id: m.id, key: this.keys[m.id] || null });
      else if (m.t === "msg") {
        if (!this.inbox.some((i) => i.from === c.id && i.mid === m.mid)) this.inbox.push({ from: c.id, to: m.to, mid: m.mid, ct: m.ct });
        if (!this.dropState) c.emit("msg-state", { t: "msg-state", mid: m.mid, to: m.to, state: "sent" });
        const r = this.clients[m.to]; if (r) r.emit("msg", { t: "msg", from: c.id, name: "N" + c.id, mid: m.mid, ct: m.ct, ts: Date.now() / 1000 });
      } else if (m.t === "ack") for (const mid of m.mids) { const i = this.inbox.findIndex((x) => x.to === c.id && x.mid === mid); if (i >= 0) { const [x] = this.inbox.splice(i, 1); const s = this.clients[x.from]; if (s) s.emit("msg-state", { t: "msg-state", mid, to: c.id, state: "delivered" }); } }
    });
  }
}
function person(hub, id, over = {}) {
  const storage = mem(), store = C.store(storage), events = { changed: [], incoming: [], keyChange: [] };
  let key = null;
  const pm = M.create({ store, chat: C, e2e: E, getKey: () => key, setKey: (k) => { key = k; }, getAcct: () => ({ id }), pins: E.pins(storage),
    isBlocked: over.isBlocked || (() => false), allowFrom: over.allowFrom || (() => true), nameOf: () => null,
    onChange: (c) => events.changed.push(c), onIncoming: (c, f, t) => events.incoming.push([f, t]), onKeyChange: (i) => events.keyChange.push(i) });
  const client = new Client(hub, id); pm.attach(client);
  return { id, store, pm, client, events, storage, key: () => key };
}

(async () => {
  // --- encryption
  const a = await E.generate(), b = await E.generate(), e = await E.generate();
  ok(E.isPub(a.pub) && a.d && a.pub !== b.pub, "key generation gives a public x.y and a private scalar");
  const ct = await E.seal(a, b.pub, "111111111", "222222222", { t: "مرحبا", at: 1 });
  ok(/^[A-Za-z0-9_-]+$/.test(ct) && !ct.includes("مرحبا"), "ciphertext is plain base64url, the text is not visible in it");
  const back = await E.open(b, a.pub, "111111111", "222222222", ct);
  ok(back && back.t === "مرحبا", "the recipient decrypts it with their private key and the sender's public key");
  ok((await E.open(e, a.pub, "111111111", "222222222", ct)) === null, "a third key cannot decrypt it");
  ok((await E.open(b, a.pub, "333333333", "222222222", ct)) === null, "claiming a different sender fails (ids are authenticated)");
  const bad = ct.slice(0, 20) + (ct[20] === "A" ? "B" : "A") + ct.slice(21);
  ok((await E.open(b, a.pub, "111111111", "222222222", bad)) === null && (await E.open(b, a.pub, "111111111", "222222222", "x")) === null, "tampered or truncated ciphertext is refused");
  ok((await E.seal(a, b.pub, "1", "2", { t: "x" })) !== (await E.seal(a, b.pub, "1", "2", { t: "x" })), "each message uses a fresh random IV");
  ok((await E.fingerprint(a.pub, b.pub)) === (await E.fingerprint(b.pub, a.pub)) && /^\d{4}( \d{4}){5}$/.test(await E.fingerprint(a.pub, b.pub)), "both sides compute the same safety number");
  const pn = E.pins(mem()); ok(pn.check("1", a.pub) === "new" && (pn.set("1", a.pub), pn.check("1", a.pub)) === "same" && pn.check("1", b.pub) === "changed", "key pinning: new, same, changed");

  // --- messenger over a fake hub
  const hub = new Hub();
  const A = person(hub, "111111111"), B = person(hub, "222222222");
  hub.connect(A.client); hub.connect(B.client); await sleep(20);
  ok(hub.keys["111111111"] === A.key().pub && hub.keys["222222222"] === B.key().pub, "on connect each side publishes its public key");
  const r = await A.pm.send("222222222", "  انتظر لحظة  ", "بوب"); await sleep(30);
  ok(r && A.store.get(r.convId).msgs[0].text === "انتظر لحظة" && A.store.get(r.convId).peerId === "222222222", "send stores the message in the contact's conversation");
  ok(!JSON.stringify(A.client.sent).includes("انتظر") , "nothing readable is ever handed to the hub client");
  const bc = B.store.byPeer("111111111");
  ok(bc && bc.msgs.length === 1 && bc.msgs[0].text === "انتظر لحظة" && !bc.msgs[0].me && bc.unread === 1, "the online recipient decrypts it into the sender's conversation, unread");
  ok(B.events.incoming.length === 1, "incoming callback fires");
  await sleep(30);
  ok(A.store.get(r.convId).msgs[0].st === "delivered" && hub.inbox.length === 0, "sender sees 'delivered' after the ack and the hub keeps nothing");
  // offline
  hub.disconnect(B.client);
  const r2 = await A.pm.send("222222222", "رسالة أثناء الإغلاق"); await sleep(30);
  ok(A.store.get(r2.convId).msgs[1].st === "sent" && hub.inbox.length === 1, "while the recipient is offline the message waits as 'sent'");
  hub.connect(B.client); await sleep(60);
  ok(B.store.byPeer("111111111").msgs.length === 2 && hub.inbox.length === 0, "it is delivered when the recipient connects");
  ok(A.store.get(r2.convId).msgs[1].st === "delivered", "and the sender is told");
  // duplicates / blocked / garbage
  const dupe = [...hub.inbox]; B.client.emit("msg", { t: "msg", from: "111111111", mid: B.store.byPeer("111111111").msgs[0].mid, ct: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ts: 1 }); await sleep(20);
  ok(B.store.byPeer("111111111").msgs.length === 2, "a redelivered message id is not added twice");
  B.client.emit("msg", { t: "msg", from: "111111111", mid: "garbage-0001", ct: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ts: 1 }); await sleep(30);
  ok(B.store.byPeer("111111111").msgs.length === 2 && B.client.sent.some((m) => m.t === "ack" && m.mids[0] === "garbage-0001"), "undecryptable mail is acked and dropped");
  const C3 = person(hub, "333333333", { isBlocked: (i) => i === "111111111" }); hub.connect(C3.client); await sleep(20);
  await A.pm.send("333333333", "x"); await sleep(40);
  ok(!C3.store.byPeer("111111111") && hub.inbox.length === 0, "mail from a blocked person is acked and never stored");
  const D = person(hub, "444444444", { allowFrom: () => false }); hub.connect(D.client); await sleep(20);
  await A.pm.send("444444444", "x"); await sleep(40);
  ok(!D.store.byPeer("111111111"), "unknown senders are dropped when the account refuses them");
  // failures
  const lonely = person(hub, "555555555"); hub.connect(lonely.client); await sleep(20);
  const rf = await lonely.pm.send("666666666", "hello"); await sleep(20);
  ok(lonely.store.get(rf.convId).msgs[0].st === "failed", "a recipient with no published key makes the send fail visibly");
  hub.dropState = true; const rt = await A.pm.send("222222222", "no answer");
  ok(A.store.get(rt.convId).msgs.at(-1).st === "sending", "an unanswered send stays 'sending' first");
  hub.dropState = false; A.client.disconnectedTest = true; hub.disconnect(A.client);
  const ro = await A.pm.send("222222222", "offline sender"); ok(A.store.get(ro.convId).msgs.at(-1).st === "failed", "sending while disconnected fails at once");
  hub.connect(A.client); await sleep(20);
  const okRetry = await A.pm.retry(ro.convId, ro.mid); await sleep(60);
  ok(okRetry && A.store.get(ro.convId).msgs.at(-1).st === "delivered", "retry resends the same message and it gets delivered");
  // key change warning
  const Bnew = person(hub, "222222222"); hub.disconnect(B.client); hub.connect(Bnew.client); await sleep(20);
  await A.pm.peerKey("222222222", true); await sleep(20);
  ok(A.events.keyChange.includes("222222222"), "a contact's changed key raises a warning");
  const r3 = await A.pm.send("222222222", "after the key change"); await sleep(60);
  ok(Bnew.store.byPeer("111111111") && Bnew.store.byPeer("111111111").msgs.some((m) => m.text === "after the key change"), "messages go to the new key afterwards");
  ok((await A.pm.safety("222222222")) === (await Bnew.pm.safety("111111111")), "both sides show the same safety number");
  console.log(`\n${n} messenger checks passed`);
})().catch((e) => { console.error("FAIL", e.stack || e); process.exit(1); });
