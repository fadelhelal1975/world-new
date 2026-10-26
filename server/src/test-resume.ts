import { WebSocketServer } from "ws";
import assert from "node:assert";
import { attach } from "./signaling.js";
import { PLClient } from "./client.js";

// PL_URL=ws://... runs the same checks against another implementation (the Python port), secret "s3cret-0123456789".
let wss: WebSocketServer | null = null;
let url = process.env.PL_URL ?? "";
const SECRET = url ? "s3cret-0123456789" : "s3cret";
if (!url) {
  wss = new WebSocketServer({ port: 0 });
  attach(wss, { pairSecret: SECRET });
  await new Promise((r) => wss!.on("listening", r));
  url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const host = new PLClient(url, "host", SECRET);
await host.ready;
const ctl = new PLClient(url, "controller", SECRET, host.sessionId);
await ctl.ready;

const got: unknown[] = [];
ctl.onData = (p, rel) => got.push(rel ? p : "V:" + p);
const states: string[] = [];
ctl.onState = (s) => states.push(s);
await sleep(100);

host.send("file-chunk-1");
await sleep(100);

ctl.kill(); // network drops on the controller
await sleep(50);
host.send("file-chunk-2"); // reliable: must be queued
host.send("file-chunk-3");
host.send("mouse-click", false); // volatile: must be dropped
await sleep(1800); // controller auto-reconnects with its token, no secret

assert.deepEqual(got, ["file-chunk-1", "file-chunk-2", "file-chunk-3"], "replayed missed, dropped volatile, no duplicates");
assert.ok(states.includes("resumed"), "reconnect used the token (resume), not a new login");
console.log("PASS: resumed without secret; replayed 2 missed messages; 0 duplicates; volatile dropped");

const bad = new PLClient(url, "controller", "wrong", host.sessionId);
let err = "";
bad.onState = (s) => {
  if (s.startsWith("error")) err = s;
};
await sleep(300);
bad.stop();
assert.match(err, /bad/);
console.log("PASS: wrong secret rejected");

host.stop();
ctl.stop();
wss?.close();
process.exit(0);
