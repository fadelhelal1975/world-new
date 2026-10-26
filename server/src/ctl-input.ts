// Controller that sends a mouse move + typed "hello" (no clicks). Used by host/probe.py.
import { PLClient } from "./client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ctl = new PLClient("ws://127.0.0.1:8099", "controller", "e2e-secret", process.argv[2]);
await ctl.ready;
await sleep(1500); // host switches from standby to streaming
ctl.send({ k: "mouse", type: "move", x: 0.5, y: 0.5 }, false);
await sleep(300);
// click inside the probe's own entry field (coords passed by probe.py) to give it focus
const [cx, cy] = [Number(process.argv[3]), Number(process.argv[4])];
ctl.send({ k: "mouse", type: "move", x: cx, y: cy }, false);
await sleep(200);
ctl.send({ k: "mouse", type: "down", button: 0, x: cx, y: cy }, false);
ctl.send({ k: "mouse", type: "up", button: 0, x: cx, y: cy }, false);
await sleep(300);
for (const ch of "hello") {
  ctl.send({ k: "key", key: ch, down: true }, false);
  ctl.send({ k: "key", key: ch, down: false }, false);
  await sleep(80);
}
for (const key of ["ArrowLeft", "Delete"]) { // special keys: "hello" -> "hell"
  ctl.send({ k: "key", key, down: true }, false);
  ctl.send({ k: "key", key, down: false }, false);
  await sleep(80);
}
await sleep(500);
process.exit(0);
