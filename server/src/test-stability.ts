// Usage: tsx src/test-stability.ts <https-url> <sessionId> <secret> [seconds]
// Holds a controller connection open through the public tunnel and reports every drop.
import { PLClient } from "./client.js";

const [, , httpsUrl, sid, secret, secs = "60"] = process.argv;
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
const c = new PLClient(httpsUrl.replace(/^https/, "wss"), "controller", secret, sid);
let frames = 0, drops = 0, lastFrame = Date.now(), maxGap = 0;
c.onState = (s) => { if (s.startsWith("down")) drops++; console.log(at(), s); };
c.onData = (p) => {
  if ((p as { k?: string }).k === "frame") {
    maxGap = Math.max(maxGap, Date.now() - lastFrame); lastFrame = Date.now(); frames++;
  }
};
await c.ready;
await new Promise((r) => setTimeout(r, Number(secs) * 1000));
console.log(`done: ${secs}s, drops=${drops}, frames=${frames}, longest gap between frames=${maxGap}ms`);
process.exit(0);
