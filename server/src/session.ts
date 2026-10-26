import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { WebSocket } from "ws";
import type { Role } from "./types.js";

export const TOKEN_TTL_MS = 24 * 3600 * 1000;
export const MAX_LOG = 2000;

let SIGN_KEY = randomBytes(32); // replaced by the persisted key when initPersistence() finds one

export function signToken(sid: string, role: Role): string {
  const body = Buffer.from(JSON.stringify({ sid, role, exp: Date.now() + TOKEN_TTL_MS })).toString("base64url");
  return body + "." + createHmac("sha256", SIGN_KEY).update(body).digest("base64url");
}

export function verifyToken(token: string): { sid: string; role: Role } | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const want = createHmac("sha256", SIGN_KEY).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (typeof p.exp !== "number" || p.exp < Date.now()) return null;
    return { sid: p.sid, role: p.role };
  } catch {
    return null;
  }
}

// Per-role mailbox: reliable messages waiting to be acked by that role.
export class Mailbox {
  nextSeq = 1;
  log: { seq: number; payload: unknown }[] = [];
  ws: WebSocket | null = null;
  missed = 0; // heartbeats sent without any sign of life from this peer

  push(payload: unknown): number {
    const seq = this.nextSeq++;
    this.log.push({ seq, payload });
    if (this.log.length > MAX_LOG) this.log.shift();
    markDirty();
    return seq;
  }
  ack(seq: number) {
    if (this.log.length && this.log[0].seq <= seq) {
      this.log = this.log.filter((m) => m.seq > seq);
      markDirty();
    }
  }
  since(seq: number) {
    return this.log.filter((m) => m.seq > seq);
  }
}

export class Session {
  box: Record<Role, Mailbox> = { host: new Mailbox(), controller: new Mailbox() };
  constructor(public secret: string, public id = randomUUID(), public createdAt = Date.now()) {}
}

export const sessions = new Map<string, Session>();

// ---- persistence: sessions + signing key survive a server restart -------------------------------
// Only small queued messages are kept (file chunks are skipped; the transfer protocol re-syncs by offset).
const MAX_PERSIST_ENTRY = 64 * 1024;
let stateFile: string | null = null;
let timer: NodeJS.Timeout | null = null;

export function markDirty() {
  if (!stateFile || timer) return;
  timer = setTimeout(flush, 200);
  timer.unref();
}

export function flush() {
  if (!stateFile) return;
  if (timer) { clearTimeout(timer); timer = null; }
  const data = {
    key: SIGN_KEY.toString("hex"),
    sessions: [...sessions.values()].map((s) => ({
      id: s.id, createdAt: s.createdAt,
      box: Object.fromEntries((["host", "controller"] as Role[]).map((r) => [r, {
        nextSeq: s.box[r].nextSeq,
        log: s.box[r].log.filter((m) => JSON.stringify(m.payload).length <= MAX_PERSIST_ENTRY),
      }])),
    })),
  };
  try {
    writeFileSync(stateFile + ".tmp", JSON.stringify(data), { mode: 0o600 });
    renameSync(stateFile + ".tmp", stateFile);
  } catch (e) {
    console.error("could not save state:", e);
  }
}

// `secret` is the current pair secret: it governs all sessions, including restored ones.
export function initPersistence(file: string, secret: string) {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) {
    try {
      const d = JSON.parse(readFileSync(file, "utf8"));
      SIGN_KEY = Buffer.from(d.key, "hex");
      for (const s of d.sessions) {
        if (Date.now() - s.createdAt > TOKEN_TTL_MS) continue;
        const x = new Session(secret, s.id, s.createdAt);
        for (const r of ["host", "controller"] as Role[]) {
          x.box[r].nextSeq = s.box[r].nextSeq;
          x.box[r].log = s.box[r].log;
        }
        sessions.set(x.id, x);
      }
      console.log(`restored ${sessions.size} session(s) from ${file}`);
    } catch (e) {
      console.error("state file unreadable, starting clean:", e);
    }
  }
  stateFile = file;
  flush();
}
