// Needs a running server (PORT 8099) and `host_agent.py --view-only` connected to it.
import { PLClient } from "./client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sid = process.argv[2];
const ctl = new PLClient("ws://127.0.0.1:8099", "controller", "e2e-secret", sid);
let frames = 0;
let bytes = 0;
let w = 0;
ctl.onData = (p) => {
  const f = p as { k?: string; jpg?: string; w?: number };
  if (f.k === "frame") {
    frames++;
    bytes += f.jpg!.length;
    w = f.w!;
  }
};
await ctl.ready;
await sleep(3000);
console.log(`frames in 3s: ${frames}, width ${w}, avg ${Math.round(bytes / Math.max(frames, 1) / 1024)} KB b64`);
if (frames === 0) { console.log("FAIL: no frames"); process.exit(1); }

const before = frames;
ctl.kill();
await sleep(3500); // auto-resume, host streams again
console.log(`after drop+resume, new frames: ${frames - before}`);
process.exit(frames - before > 0 ? 0 : 1);
