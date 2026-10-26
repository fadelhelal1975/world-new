// Real server process killed hard and restarted: both sides must resume with their tokens (no secret),
// and a message queued for the absent controller must still be delivered afterwards.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import assert from "node:assert";
import { PLClient } from "./client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SECRET = "restart-test-secret-0123";
const dir = mkdtempSync(join(tmpdir(), "plstate-"));
const port: number = await new Promise((res) => { const s = createServer().listen(0, () => { const p = (s.address() as any).port; s.close(() => res(p)); }); });

function startServer(): Promise<ChildProcess> {
  const p = process.env.PL_PYSERVER
    ? spawn("python", ["-u", "../app/signal_server.py", "--port", String(port), "--secret", SECRET, "--state", join(dir, "state.json")])
    : spawn(process.execPath, ["--import", "tsx", "src/index.ts"],
    { env: { ...process.env, PORT: String(port), PAIR_SECRET: SECRET, PL_STATE: join(dir, "state.json") } });
  let out = "";
  return new Promise((res, rej) => {
    p.stdout!.on("data", (d) => { out += d; if (out.includes("Pair secret")) { const r = out.split("\n").find((l) => l.includes("restored")); if (r) console.log("  server log:", r.trim()); res(p); } });
    p.stderr!.on("data", (d) => (out += d));
    setTimeout(() => rej(new Error("server did not start: " + out)), 15000);
    p.on("exit", () => { lastOut = out; });
  });
}
let lastOut = "";

let server = await startServer();
const url = `ws://127.0.0.1:${port}`;
const host = new PLClient(url, "host", SECRET); await host.ready;
const ctl = new PLClient(url, "controller", SECRET, host.sessionId); await ctl.ready;
const hostStates: string[] = [], ctlStates: string[] = [], got: unknown[] = [];
host.onState = (s) => hostStates.push(s);
ctl.onState = (s) => ctlStates.push(s);
ctl.onData = (p, rel) => { if (rel) got.push(p); };
await sleep(200);

host.send("before-restart");
await sleep(300);
ctl.kill(); // controller drops, so the next message is queued server-side for it
await sleep(100);
host.send("queued-while-controller-away");
await sleep(600); // let the debounced state write land

server.kill(); // hard kill: no graceful flush
await sleep(500);
console.log("server killed, restarting...");
server = await startServer();
await sleep(4500); // clients back off 1s,2s,... then resume

assert.ok(hostStates.includes("resumed"), "host resumed with its token after the restart: " + hostStates);
assert.ok(ctlStates.includes("resumed"), "controller resumed with its token after the restart: " + ctlStates);
assert.deepEqual(got, ["before-restart", "queued-while-controller-away"], "queued message survived the restart, no duplicates");
host.send("after-restart");
await sleep(300);
assert.deepEqual(got.at(-1), "after-restart", "traffic flows again");
console.log("PASS: server restarted; host + controller resumed by token, queued message delivered, no duplicates");

host.stop(); ctl.stop(); server.kill();
rmSync(dir, { recursive: true, force: true });
await sleep(200);
process.exit(0);
