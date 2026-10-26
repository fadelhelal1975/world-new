import WebSocket from "ws";
import type { Role, ServerMsg } from "./types.js";

// Reconnecting client: resumes with its token and last received seq. Backoff 1s -> 30s.
export class PLClient {
  ws: WebSocket | null = null;
  sessionId?: string;
  token?: string;
  lastSeq = 0;
  peerUp = false;
  stopped = false;
  attempts = 0;
  onData: (payload: unknown, reliable: boolean) => void = () => {};
  onState: (s: string) => void = () => {};
  onPeer: (up: boolean) => void = () => {};
  ready: Promise<void>;
  private resolveReady!: () => void;

  constructor(private url: string, private role: Role, private secret: string, sessionId?: string) {
    this.sessionId = sessionId;
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    const ws = (this.ws = new WebSocket(this.url));
    ws.on("open", () =>
      ws.send(
        JSON.stringify(
          this.token
            ? { t: "hello", role: this.role, token: this.token, lastSeq: this.lastSeq }
            : { t: "hello", role: this.role, secret: this.secret, sessionId: this.sessionId },
        ),
      ),
    );
    ws.on("message", (raw) => {
      const m: ServerMsg = JSON.parse(raw.toString());
      if (m.t === "welcome") {
        this.token = m.token;
        this.sessionId = m.sessionId;
        this.attempts = 0;
        this.onState(m.resumed ? "resumed" : "connected");
        this.resolveReady();
      } else if (m.t === "ping") ws.send(JSON.stringify({ t: "pong" }));
      else if (m.t === "peer") {
        this.peerUp = m.state === "up";
        this.onPeer(this.peerUp);
      }
      else if (m.t === "data") {
        if (m.seq > 0) {
          if (m.seq <= this.lastSeq) return; // duplicate after replay
          this.lastSeq = m.seq;
          ws.send(JSON.stringify({ t: "ack", seq: m.seq }));
        }
        this.onData(m.payload, m.seq > 0);
      } else if (m.t === "error") {
        this.onState("error:" + m.reason);
        if (this.token && /token/.test(m.reason)) this.token = undefined; // token dead: fall back to secret
      }
    });
    ws.on("close", () => {
      if (this.stopped) return;
      const delay = Math.min(1000 * 2 ** this.attempts++, 30_000);
      this.onState(`down, retry in ${delay}ms`);
      setTimeout(() => this.connect(), delay);
    });
    ws.on("error", () => {});
  }

  send(payload: unknown, reliable = true) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "data", payload, reliable }));
    else if (reliable) throw new Error("offline: reliable send needs a live link");
  }
  kill() {
    this.ws?.terminate(); // simulates a network drop
  }
  stop() {
    this.stopped = true;
    this.ws?.close();
  }
}
