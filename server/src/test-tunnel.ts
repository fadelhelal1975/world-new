// Usage: tsx src/test-tunnel.ts <https-url> <sessionId> <secret>
// Checks, over the public tunnel: viewer reachable, real login streams frames, wrong secret is rate-limited.
import WebSocket from "ws";
import { PLClient } from "./client.js";

const [, , httpsUrl, sid, secret] = process.argv;
const wsUrl = httpsUrl.replace(/^https/, "wss");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const page = await fetch(httpsUrl);
console.log("viewer over https:", page.status, (await page.text()).includes("sawa") ? "ok" : "unexpected body");

const ctl = new PLClient(wsUrl, "controller", secret, sid);
let frames = 0;
ctl.onData = (p) => { if ((p as { k?: string }).k === "frame") frames++; };
await ctl.ready;
await sleep(3000);
console.log("frames in 3s through tunnel:", frames);
ctl.stop();

const attempt = (s: string) =>
  new Promise<string>((res) => {
    const ws = new WebSocket(wsUrl);
    ws.on("open", () => ws.send(JSON.stringify({ t: "hello", role: "controller", sessionId: sid, secret: s })));
    ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.t === "error") res(m.reason); if (m.t === "welcome") { res("WELCOME"); ws.close(); } });
    ws.on("error", () => res("socket error"));
    setTimeout(() => res("timeout"), 5000);
  });
const results: string[] = [];
for (let i = 0; i < 7; i++) results.push(await attempt("wrong-secret-" + i));
console.log("wrong-secret attempts:", results.join(" | "));
console.log("legit login after block:", await attempt(secret));
process.exit(0);
