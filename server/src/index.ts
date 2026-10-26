import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { WebSocketServer } from "ws";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { attach } from "./signaling.js";
import { flush, initPersistence } from "./session.js";

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? "127.0.0.1";
const pairSecret = process.env.PAIR_SECRET ?? randomBytes(16).toString("base64url");
if (pairSecret.length < 16) {
  console.error("PAIR_SECRET must be at least 16 characters");
  process.exit(1);
}

// Serves the browser viewer; the controller needs nothing installed.
const viewerPath = fileURLToPath(new URL("../public/viewer.html", import.meta.url));
const http = createServer((req, res) => {
  if (req.url === "/" || req.url === "/viewer.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(readFileSync(viewerPath));
  } else if (req.url === "/ft.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    res.end(readFileSync(fileURLToPath(new URL("../public/ft.js", import.meta.url))));
  } else {
    res.writeHead(404).end();
  }
});
initPersistence(process.env.PL_STATE ?? fileURLToPath(new URL("../data/state.json", import.meta.url)), pairSecret);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { flush(); process.exit(0); });
const wss = new WebSocketServer({ server: http, maxPayload: 16 * 1024 * 1024 });
attach(wss, { pairSecret });
http.listen(port, host, () => {
  console.log(`sawa on http://${host}:${port}  (viewer at /, websocket on same port)`);
  console.log(`Pair secret: ${pairSecret}`);
});
