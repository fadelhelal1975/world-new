// Resumable file transfer over sawa's reliable channel. Loaded as a plain script in the browser
// (window.PLFT) and evaluated by the Node tests. The Python host implements the other side (host/transfer.py).
//
// Sender   -> offer{id,name,size}, chunk{id,off,data}
// Receiver -> accept{id,offset}, ack{id,off}, complete{id,ok,size,sha256?}, reject{id,reason}
// `offset` is how many bytes the receiver already holds, so any offer (re)starts from that point.
var PLFT = (function () {
  const CHUNK = 128 * 1024;
  const WINDOW = 8; // chunks in flight

  function b64enc(u8) {
    if (typeof Buffer !== "undefined") return Buffer.from(u8).toString("base64");
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64dec(s) {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "base64"));
    const b = atob(s), u = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    return u;
  }

  // src = { id, name, size, read(off, len) -> Promise<Uint8Array> }
  class Sender {
    constructor(send, src, onProgress) {
      this.send = send; this.src = src; this.onProgress = onProgress || function () {};
      this.pos = 0; this.acked = 0; this.done = false; this.pumping = false;
      this.finished = new Promise((res, rej) => { this._res = res; this._rej = rej; });
    }
    offer() { // call at start and again every time the link comes back
      if (this.done) return;
      this.send({ k: "ft-offer", id: this.src.id, name: this.src.name, size: this.src.size });
    }
    async onMsg(m) {
      if (m.id !== this.src.id || this.done) return;
      if (m.k === "ft-accept") { this.pos = this.acked = Math.min(m.offset, this.src.size); this.onProgress(this.acked, this.src.size); await this.pump(); }
      else if (m.k === "ft-ack") { if (m.off > this.acked) { this.acked = m.off; this.onProgress(this.acked, this.src.size); } await this.pump(); }
      else if (m.k === "ft-complete") { this.done = true; this.onProgress(this.src.size, this.src.size); this._res(m); }
      else if (m.k === "ft-reject") { this.done = true; this._rej(new Error(m.reason || "rejected")); }
    }
    async pump() {
      if (this.pumping) return;
      this.pumping = true;
      try {
        while (!this.done && this.pos < this.src.size && this.pos - this.acked < CHUNK * WINDOW) {
          const off = this.pos, len = Math.min(CHUNK, this.src.size - off);
          const data = await this.src.read(off, len);
          if (this.pos !== off) continue; // an accept moved us while reading: drop the stale read
          this.send({ k: "ft-chunk", id: this.src.id, off, data: b64enc(data) });
          this.pos = off + len;
        }
      } finally { this.pumping = false; }
    }
  }

  // open({id,name,size}) -> sink { written, write(off, u8), finish() }; a sink that already holds bytes resumes.
  class Receiver {
    constructor(send, open, onProgress) {
      this.send = send; this.open = open; this.onProgress = onProgress || function () {};
      this.t = new Map(); this.q = Promise.resolve();
    }
    onMsg(m) { this.q = this.q.then(() => this._on(m)).catch((e) => console.error("ft receiver:", e)); return this.q; }
    async _on(m) {
      if (m.k === "ft-offer") {
        let t = this.t.get(m.id);
        if (!t) { t = { sink: await this.open(m), size: m.size, name: m.name, done: false }; this.t.set(m.id, t); }
        if (t.sink.written >= t.size) return this._complete(m.id, t);
        this.send({ k: "ft-accept", id: m.id, offset: t.sink.written });
      } else if (m.k === "ft-chunk") {
        const t = this.t.get(m.id);
        if (!t) return;
        if (m.off === t.sink.written) await t.sink.write(m.off, b64dec(m.data)); // duplicates/gaps are ignored
        this.onProgress(m.id, t.name, t.sink.written, t.size);
        if (t.sink.written >= t.size) return this._complete(m.id, t);
        this.send({ k: "ft-ack", id: m.id, off: t.sink.written });
      }
    }
    async _complete(id, t) {
      if (!t.done) { t.done = true; await t.sink.finish(); }
      this.send({ k: "ft-complete", id, ok: true, size: t.size });
    }
  }

  return { CHUNK, WINDOW, Sender, Receiver, b64enc, b64dec };
})();
if (typeof module !== "undefined") module.exports = PLFT;
