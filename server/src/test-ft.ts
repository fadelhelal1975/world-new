// Real end-to-end: in-process server + the real Python host agent + a Node controller using public/ft.js.
// Link is cut in the middle of an upload and a download; both must finish byte-identical without restarting.
import { WebSocketServer } from "ws";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert";
import { attach } from "./signaling.js";
import { PLClient } from "./client.js";

const PLFT = new Function(readFileSync(fileURLToPath(new URL("../public/ft.js", import.meta.url)), "utf8") + "\nreturn PLFT;")();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const home = mkdtempSync(join(tmpdir(), "plhome-"));
const wss = new WebSocketServer({ port: 0 });
attach(wss, { pairSecret: "test-secret-0123456789" });
await new Promise((r) => wss.on("listening", r));
const url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;

const hostProc = spawn("python", ["-u", "-W", "ignore", fileURLToPath(new URL("../../host/host_agent.py", import.meta.url)),
  "--url", url, "--secret", "test-secret-0123456789", "--fps", "1"], { env: { ...process.env, PERSISTLINK_HOME: home } });
let hostLog = "";
const sid: string = await new Promise((res, rej) => {
  hostProc.stdout.on("data", (d) => { hostLog += d; const m = /session=([0-9a-f-]{36})/.exec(hostLog); if (m) res(m[1]); });
  setTimeout(() => rej(new Error("host did not start: " + hostLog)), 15000);
});

const ctl = new PLClient(url, "controller", "test-secret-0123456789", sid);
await ctl.ready;
let sentChunkBytes = 0;
const send = (payload: any) => {
  try { ctl.send(payload, true); if (payload.k === "ft-chunk") sentChunkBytes += payload.data.length; } catch { /* offline: resume re-offers */ }
};

// ---- download side state -------------------------------------------------------------------
const sinks = new Map<string, { chunks: Buffer[]; written: number }>();
let downloadDone: (b: Buffer) => void = () => {};
let downloadKill = false;
const receiver = new PLFT.Receiver(send, (m: any) => {
  const s = { chunks: [] as Buffer[], written: 0, write(_o: number, u8: Uint8Array) { s.chunks.push(Buffer.from(u8)); s.written += u8.length; },
    finish() { downloadDone(Buffer.concat(s.chunks)); } };
  return s;
}, (_id: string, _n: string, written: number, size: number) => {
  if (!downloadKill && written > size * 0.4) { downloadKill = true; console.log("  cutting link during download at", Math.round((written / size) * 100) + "%"); ctl.kill(); }
});

let sender: any = null;
let files: any[] = [];
ctl.onData = (p: any) => {
  if (!p || typeof p.k !== "string" || !p.k.startsWith("ft-")) return;
  if (p.k === "ft-files") files = p.files;
  else if (p.k === "ft-offer" || p.k === "ft-chunk") receiver.onMsg(p);
  else sender?.onMsg(p);
};
ctl.onPeer = (up) => { if (up && sender && !sender.done) sender.offer(); };

// ---- A: upload 24 MB, link cut at 40% ---------------------------------------------------------
const SIZE = 24 * 1024 * 1024;
const up = randomBytes(SIZE);
const evilName = "..\\..\\evil upload.bin";
let cut = false;
sender = new PLFT.Sender(send, {
  id: "a1b2c3d4e5f60718", name: evilName, size: SIZE,
  read: async (off: number, len: number) => up.subarray(off, off + len),
}, (acked: number, size: number) => {
  if (!cut && acked > size * 0.4) { cut = true; console.log("  cutting link during upload at", Math.round((acked / size) * 100) + "%"); ctl.kill(); }
});
console.log("upload 24 MB with a mid-transfer link cut...");
const t0 = Date.now();
sender.offer();
await Promise.race([sender.finished, sleep(60000).then(() => { throw new Error("upload timeout"); })]);
const recvDir = join(home, "received");
const got = readdirSync(recvDir);
assert.deepEqual(got, ["evil upload.bin"], "path traversal in name must be neutralised, got " + got);
assert.equal(sha(readFileSync(join(recvDir, got[0]))), sha(up), "uploaded file identical");
assert.equal(readdirSync(join(home, "partial")).length, 0, "no leftover partial files");
const overhead = sentChunkBytes / (SIZE * 4 / 3);
assert.ok(overhead < 1.4, "resume must not restart from zero (sent " + overhead.toFixed(2) + "x)");
console.log(`PASS upload: identical after link cut, sent ${overhead.toFixed(2)}x the file (not 1.4x+), ${(Date.now() - t0) / 1000}s, traversal name neutralised`);

// ---- B: download 24 MB from share/, link cut at 40% ---------------------------------------------
const down = randomBytes(SIZE);
writeFileSync(join(home, "share", "big.bin"), down);
send({ k: "ft-list" });
await sleep(500);
assert.deepEqual(files.map((f) => f.name), ["big.bin"], "share listing");
console.log("download 24 MB with a mid-transfer link cut...");
const done = new Promise<Buffer>((res) => (downloadDone = res));
send({ k: "ft-get", name: "big.bin" });
const dl = await Promise.race([done, sleep(60000).then(() => { throw new Error("download timeout"); })]);
assert.equal(sha(dl), sha(down), "downloaded file identical");
console.log("PASS download: identical after link cut");

// ---- C: things that must be refused --------------------------------------------------------------
send({ k: "ft-get", name: "..\\..\\Windows\\win.ini" });
send({ k: "ft-offer", id: "../../x", name: "x", size: 5 });
await sleep(600);
assert.ok(!existsSync(join(home, "received", "win.ini")) && readdirSync(recvDir).length === 1, "nothing outside share/ readable, bad id ignored");
console.log("PASS refusals: files outside share/ and malformed ids rejected");

ctl.stop(); hostProc.kill(); wss.close();
await sleep(200);
process.exit(0);
