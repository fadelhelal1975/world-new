// Test helper: a raw hub websocket that behaves like another sawa user for the offline-messenger journeys.
// It encrypts and decrypts with the real app/ui/e2e.js, so the journeys prove the app and the hub speak the same format.
const E = require("../app/ui/e2e.js");

class Peer {
  constructor(ws, reg) {
    Object.assign(this, { ws, id: reg.id, inbox: [], states: [], keys: {}, waiters: {}, autoAck: true });
    ws.addEventListener("message", (d) => this.onMessage(JSON.parse(d.data)));
  }
  async init() { this.k = await E.generate(); this.ws.send(JSON.stringify({ t: "pubkey", key: this.k.pub })); return this; }
  async onMessage(m) {
    if (m.t === "key") { (this.waiters[m.id] || []).splice(0).forEach((r) => r(m.key)); }
    else if (m.t === "msg-state") this.states.push(m);
    else if (m.t === "msg") {
      const key = await this.key(m.from);
      const o = key && (await E.open(this.k, key, m.from, this.id, m.ct));
      this.inbox.push({ from: m.from, text: o && o.t, mid: m.mid });
      if (this.autoAck) this.ack(m.mid);
    }
  }
  key(id) {
    if (this.keys[id]) return Promise.resolve(this.keys[id]);
    return new Promise((res) => { (this.waiters[id] ||= []).push((k) => { if (k) this.keys[id] = k; res(k); }); this.ws.send(JSON.stringify({ t: "getkey", id })); });
  }
  ack(mid) { this.ws.send(JSON.stringify({ t: "ack", mids: [mid] })); }
  async send(to, text) {
    const key = await this.key(to);
    const mid = "peer" + Math.random().toString(36).slice(2, 12);
    const ct = await E.seal(this.k, key, this.id, to, { t: text, at: Date.now() });
    this.ws.send(JSON.stringify({ t: "msg", to, mid, ct }));
    return mid;
  }
}
module.exports = { Peer };
