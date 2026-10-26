// Resumable signaling client (protocol: app/signal_server.py). Reconnects with its token after any drop and
// receives the reliable messages it missed; volatile messages (frames, input) are never replayed.
class Signal {
  constructor(url, role, secret, sessionId) {
    Object.assign(this, { url, role, secret, sessionId });
    this.token = null; this.lastSeq = 0; this.attempts = 0; this.stopped = false; this.ws = null;
    this.handlers = {}; this.peerUp = false; this.welcomed = false;
  }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
  emit(ev, ...a) { (this.handlers[ev] || []).forEach((f) => f(...a)); }

  connect() {
    if (this.stopped) return;
    const ws = (this.ws = new WebSocket(this.url));
    ws.onopen = () => ws.send(JSON.stringify(this.token
      ? { t: "hello", role: this.role, token: this.token, lastSeq: this.lastSeq }
      : { t: "hello", role: this.role, secret: this.secret, sessionId: this.sessionId }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === "welcome") {
        const resumed = m.resumed; this.welcomed = true; this.token = m.token; this.sessionId = m.sessionId; this.attempts = 0;
        this.emit("welcome", m); this.emit("state", resumed ? "resumed" : "connected");
      } else if (m.t === "ping") ws.send('{"t":"pong"}');
      else if (m.t === "peer") { this.peerUp = m.state === "up"; this.emit("peer", this.peerUp, !!m.fresh); }
      else if (m.t === "error") {
        if (/token/.test(m.reason)) this.token = null;
        this.emit("error", m.reason);
        if (/secret|session|too many/.test(m.reason)) this.stopped = true; // wrong code: retrying cannot help
      } else if (m.t === "data") {
        if (m.seq) {
          if (m.seq <= this.lastSeq) return;
          this.lastSeq = m.seq; ws.send(JSON.stringify({ t: "ack", seq: m.seq }));
        }
        this.emit("data", m.payload, m.seq > 0);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.peerUp = false;
      if (this.stopped) { this.emit("state", "closed"); return; }
      // first contact: steady 2 s retries (a new tunnel name may still be propagating); afterwards back off
      const d = this.token ? Math.min(1000 * 2 ** this.attempts++, 15000) : 2000;
      this.emit("state", "reconnecting", d);
      setTimeout(() => this.connect(), d);
    };
  }
  get open() { return this.ws && this.ws.readyState === 1; }
  send(payload, reliable = true) {
    if (!this.open) return false;
    this.ws.send(JSON.stringify({ t: "data", payload, reliable }));
    return true;
  }
  close() { this.stopped = true; if (this.ws) this.ws.close(); }
}

// Connection codes: "PL1." + base64url(JSON {u: signaling url, s: session id, k: secret})
const Code = {
  make(u, s, k) {
    const b = btoa(unescape(encodeURIComponent(JSON.stringify({ u, s, k }))));
    return "PL1." + b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  parse(code) {
    const c = String(code).trim();
    if (!c.startsWith("PL1.")) throw new Error("bad code");
    const b = c.slice(4).replace(/-/g, "+").replace(/_/g, "/");
    const j = JSON.parse(decodeURIComponent(escape(atob(b + "===".slice((b.length + 3) % 4)))));
    if (!/^wss?:\/\//.test(j.u) || !j.s || !j.k) throw new Error("bad code");
    return j;
  },
};
