import { type WebSocketServer, type WebSocket } from "ws";
import { timingSafeEqual } from "node:crypto";
import { Session, sessions, signToken, verifyToken, markDirty, TOKEN_TTL_MS } from "./session.js";
import type { ClientMsg, Role, ServerMsg } from "./types.js";

const send = (ws: WebSocket | null, m: ServerMsg) => {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
};
const other = (r: Role): Role => (r === "host" ? "controller" : "host");

function secretOk(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Brute-force guard: 5 failed logins per client IP => blocked for 15 minutes.
const MAX_BUFFERED = 256 * 1024; // bytes queued to one client before volatile data is skipped
const MAX_MISSED = 4; // heartbeats (10 s apart) tolerated before a silent client is dropped
const FAIL_LIMIT = 5;
const BLOCK_MS = 15 * 60 * 1000;
const fails = new Map<string, { n: number; until: number }>();

export function attach(wss: WebSocketServer, opts: { pairSecret: string }) {
  wss.on("connection", (ws, req) => {
    let sess: Session | null = null;
    let role: Role | null = null;
    const helloTimer = setTimeout(() => ws.close(4001, "hello timeout"), 5000);
    // behind cloudflared the real client IP is in this header (server only listens on loopback)
    const ip = String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "?");

    const reject = (reason: string, countFail = true) => {
      if (countFail) {
        const f = fails.get(ip) ?? { n: 0, until: 0 };
        f.n++;
        if (f.n >= FAIL_LIMIT) { f.until = Date.now() + BLOCK_MS; f.n = 0; }
        fails.set(ip, f);
      }
      send(ws, { t: "error", reason });
      ws.close(4003, reason);
    };
    if ((fails.get(ip)?.until ?? 0) > Date.now()) {
      clearTimeout(helloTimer);
      return reject("too many failures, try later", false);
    }

    ws.on("message", (raw) => {
      let m: ClientMsg;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (!sess || !role) {
        if (m.t !== "hello") return reject("hello first");
        clearTimeout(helloTimer);
        let resumed = false;

        if (m.token) {
          // resume: no password again
          const v = verifyToken(m.token);
          const s = v && sessions.get(v.sid);
          if (!v || !s) return reject("bad or expired token");
          sess = s;
          role = v.role;
          resumed = true;
        } else if (m.role === "host" && !m.sessionId) {
          if (!m.secret || !secretOk(m.secret, opts.pairSecret)) return reject("bad secret");
          sess = new Session(opts.pairSecret);
          sessions.set(sess.id, sess);
          markDirty();
          role = "host";
        } else if (m.role === "controller" && m.sessionId) {
          const s = sessions.get(m.sessionId);
          if (!s || !m.secret || !secretOk(m.secret, s.secret)) return reject("bad session or secret");
          sess = s;
          role = "controller";
        } else {
          return reject("bad hello");
        }

        const box = sess.box[role];
        if (box.ws && box.ws !== ws) box.ws.close(4000, "replaced"); // newer connection wins
        box.ws = ws;
        box.missed = 0;
        send(ws, { t: "welcome", sessionId: sess.id, token: signToken(sess.id, role), role, resumed });

        // reconciliation: replay what this role missed
        if (!resumed) { box.log = []; markDirty(); } // stale data of a previous login is meaningless to a new one
        const last = resumed ? (m.lastSeq ?? 0) : 0;
        box.ack(last);
        for (const x of box.since(last)) send(ws, { t: "data", seq: x.seq, payload: x.payload });

        const peer = sess.box[other(role)];
        send(ws, { t: "peer", state: peer.ws ? "up" : "down" });
        send(peer.ws, { t: "peer", state: "up", fresh: !resumed });
        return;
      }

      const peer = sess.box[other(role)];
      sess.box[role].missed = 0; // any traffic proves the link is alive, not just pong
      if (m.t === "pong") { /* nothing else to do */ }
      else if (m.t === "ack") sess.box[role].ack(m.seq);
      else if (m.t === "data") {
        if (m.reliable) {
          const seq = peer.push(m.payload); // queued even if peer is offline
          send(peer.ws, { t: "data", seq, payload: m.payload });
        } else {
          // volatile: dropped if offline, and dropped when the receiver is not keeping up (slow phone link).
          // Without this the frames pile up in front of the ping and the link looks dead.
          if (!peer.ws || peer.ws.bufferedAmount < MAX_BUFFERED) send(peer.ws, { t: "data", seq: 0, payload: m.payload });
        }
      }
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      if (!sess || !role) return;
      const box = sess.box[role];
      if (box.ws !== ws) return; // already replaced
      box.ws = null;
      send(sess.box[other(role)].ws, { t: "peer", state: "down" });
    });
    ws.on("error", () => {});
  });

  // heartbeat: detect dead links in ~20s instead of waiting for TCP
  setInterval(() => {
    for (const s of sessions.values())
      for (const r of ["host", "controller"] as Role[]) {
        const b = s.box[r];
        if (!b.ws) continue;
        if (b.missed >= MAX_MISSED) {
          b.ws.terminate();
          continue;
        }
        b.missed++;
        send(b.ws, { t: "ping" });
      }
    for (const [id, s] of sessions) if (Date.now() - s.createdAt > TOKEN_TTL_MS) sessions.delete(id);
  }, 10_000).unref();
}
