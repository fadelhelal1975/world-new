"""sawa signaling server (Python port of server/src, same wire protocol and state file format).

Resumable sessions: a client that reconnects with its token and last received seq gets the missed reliable
messages replayed. Volatile messages (video frames, input) are never queued.
Run standalone:  python signal_server.py --port 8080 --secret <at least 16 chars>
"""
import argparse
import asyncio
import base64
import hashlib
import hmac
import json
import os
import secrets
import time
import uuid

from aiohttp import WSMsgType, web

TOKEN_TTL = 24 * 3600
MAX_LOG = 2000
MAX_BUFFERED = 256 * 1024     # bytes queued to one client before volatile data is skipped
MAX_MISSED = 4                # 10 s heartbeats tolerated before a silent client is dropped
FAIL_LIMIT, BLOCK_S = 5, 15 * 60
MAX_PERSIST_ENTRY = 64 * 1024
ROLES = ("host", "controller")
other = {"host": "controller", "controller": "host"}


class Mailbox:
    def __init__(self):
        self.next_seq = 1
        self.log = []
        self.ws = None
        self.transport = None
        self.missed = 0


class Session:
    def __init__(self, secret, sid=None, created=None, role_secrets=None):
        self.id = sid or str(uuid.uuid4())
        self.created = created or time.time()
        self.secret = secret
        # hub calls hand the caller only the host secret and the callee only the controller secret, so neither can take the other's role
        self.role_secret = role_secrets or {"host": secret, "controller": secret}
        self.box = {r: Mailbox() for r in ROLES}


class SignalServer:
    def __init__(self, pair_secret, state_file=None):
        if len(pair_secret) < 16:
            raise ValueError("pair secret must be at least 16 characters")
        self.secret = pair_secret
        self.sessions = {}
        self.key = secrets.token_bytes(32)
        self.fails = {}
        self.state_file = state_file
        self._dirty = None
        self.max_msg = 16 * 1024 * 1024     # the hub lowers these: a call relays only small signaling messages
        self.max_log_bytes = None
        self.allowed_kinds = None           # None = anything; the hub allows only call-signaling kinds
        self.ip_fn = None                   # request -> client address (the hub supplies its proxy-aware version)
        if state_file:
            self._load()
            self.flush()

    def new_session(self, secret=None):
        """Create a session without a host login (the hub hands each side its own role secret)."""
        s = Session(secret or secrets.token_urlsafe(18), role_secrets={"host": secrets.token_urlsafe(18), "controller": secrets.token_urlsafe(18)})
        self.sessions[s.id] = s
        return s

    async def drop_session(self, sid, reason=b"call ended"):
        """Remove a session and close both relay sockets (a finished call must not keep relaying)."""
        s = self.sessions.pop(sid, None)
        if not s:
            return
        for b in s.box.values():
            if b.ws is not None:
                asyncio.ensure_future(b.ws.close(code=4004, message=reason))
                b.ws = b.transport = None

    # ---- tokens ----------------------------------------------------------------------------
    def sign(self, sid, role):
        body = base64.urlsafe_b64encode(json.dumps({"sid": sid, "role": role, "exp": int((time.time() + TOKEN_TTL) * 1000)}).encode()).rstrip(b"=")
        sig = base64.urlsafe_b64encode(hmac.new(self.key, body, hashlib.sha256).digest()).rstrip(b"=")
        return (body + b"." + sig).decode()

    def verify(self, token):
        try:
            body, sig = token.split(".")
            want = hmac.new(self.key, body.encode(), hashlib.sha256).digest()
            got = base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4))
            if not hmac.compare_digest(got, want):
                return None
            p = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
            if p["exp"] < time.time() * 1000 or p["role"] not in ROLES:
                return None
            return p["sid"], p["role"]
        except Exception:
            return None

    # ---- persistence (same JSON layout as the Node server) ---------------------------------
    def mark_dirty(self):
        if self.state_file and self._dirty is None:
            self._dirty = asyncio.get_running_loop().call_later(0.2, self.flush)

    def flush(self):
        if not self.state_file:
            return
        if self._dirty:
            self._dirty.cancel()
            self._dirty = None
        data = {"key": self.key.hex(), "sessions": [{
            "id": s.id, "createdAt": int(s.created * 1000),
            "box": {r: {"nextSeq": s.box[r].next_seq,
                        "log": [m for m in s.box[r].log if len(json.dumps(m["payload"])) <= MAX_PERSIST_ENTRY]}
                    for r in ROLES}} for s in self.sessions.values()]}
        try:
            os.makedirs(os.path.dirname(os.path.abspath(self.state_file)), exist_ok=True)
            tmp = self.state_file + ".tmp"
            with open(tmp, "w") as f:
                json.dump(data, f)
            os.replace(tmp, self.state_file)
        except OSError as e:
            print("could not save state:", e)

    def _load(self):
        if not os.path.exists(self.state_file):
            return
        try:
            d = json.load(open(self.state_file))
            self.key = bytes.fromhex(d["key"])
            for s in d["sessions"]:
                if time.time() - s["createdAt"] / 1000 > TOKEN_TTL:
                    continue
                x = Session(self.secret, s["id"], s["createdAt"] / 1000)
                for r in ROLES:
                    x.box[r].next_seq = s["box"][r]["nextSeq"]
                    x.box[r].log = s["box"][r]["log"]
                self.sessions[x.id] = x
            print(f"restored {len(self.sessions)} session(s) from {self.state_file}")
        except Exception as e:
            print("state file unreadable, starting clean:", e)

    # ---- websocket handler ------------------------------------------------------------------
    async def _send(self, ws, msg):
        if ws is not None and not ws.closed:
            try:
                await ws.send_str(json.dumps(msg))
            except Exception:
                pass

    async def ws_handler(self, request):
        ws = web.WebSocketResponse(max_msg_size=self.max_msg, heartbeat=None)
        await ws.prepare(request)
        ip = self.ip_fn(request) if self.ip_fn else (request.headers.get("CF-Connecting-IP") or request.remote or "?")
        transport = request.transport
        sess = role = None

        async def reject(reason, count=True):
            if count:
                f = self.fails.setdefault(ip, {"n": 0, "until": 0})
                f["n"] += 1
                if f["n"] >= FAIL_LIMIT:
                    f["until"], f["n"] = time.time() + BLOCK_S, 0
            await self._send(ws, {"t": "error", "reason": reason})
            await ws.close(code=4003, message=reason.encode()[:100])

        if self.fails.get(ip, {}).get("until", 0) > time.time():
            await reject("too many failures, try later", count=False)
            return ws

        try:
            while True:
                try:
                    msg = await asyncio.wait_for(ws.receive(), 5 if sess is None else None)
                except asyncio.TimeoutError:
                    await ws.close(code=4001, message=b"hello timeout")
                    break
                if msg.type != WSMsgType.TEXT:
                    break
                try:
                    m = json.loads(msg.data)
                except ValueError:
                    continue
                t = m.get("t")

                if sess is None:
                    if t != "hello":
                        await reject("hello first")
                        break
                    resumed = False
                    if m.get("token"):
                        v = self.verify(m["token"])
                        s = v and self.sessions.get(v[0])
                        if not v or not s:
                            await reject("bad or expired token")
                            break
                        sess, role, resumed = s, v[1], True
                    elif m.get("role") == "host" and not m.get("sessionId"):
                        if not hmac.compare_digest(str(m.get("secret", "")).encode(), self.secret.encode()):
                            await reject("bad secret")
                            break
                        sess = Session(self.secret)
                        self.sessions[sess.id] = sess
                        role = "host"
                        self.mark_dirty()
                    elif m.get("role") == "host" and m.get("sessionId"):
                        # a host joining a session that was created for it (hub calls: the hub makes the session)
                        s = self.sessions.get(m["sessionId"])
                        if not s or not hmac.compare_digest(str(m.get("secret", "")).encode(), s.role_secret["host"].encode()):
                            await reject("bad session or secret")
                            break
                        sess, role = s, "host"
                    elif m.get("role") == "controller" and m.get("sessionId"):
                        s = self.sessions.get(m["sessionId"])
                        if not s or not hmac.compare_digest(str(m.get("secret", "")).encode(), s.role_secret["controller"].encode()):
                            await reject("bad session or secret")
                            break
                        sess, role = s, "controller"
                    else:
                        await reject("bad hello")
                        break

                    box = sess.box[role]
                    if box.ws is not None and box.ws is not ws:
                        asyncio.ensure_future(box.ws.close(code=4000, message=b"replaced"))  # newer wins
                    box.ws, box.transport, box.missed = ws, transport, 0
                    await self._send(ws, {"t": "welcome", "sessionId": sess.id, "token": self.sign(sess.id, role),
                                          "role": role, "resumed": resumed})
                    if not resumed:
                        box.log.clear()  # stale signaling/transfer data of a previous login is meaningless to a new one
                        self.mark_dirty()
                    last = int(m.get("lastSeq") or 0) if resumed else 0
                    self._ack(box, last)
                    for x in [x for x in box.log if x["seq"] > last]:
                        await self._send(ws, {"t": "data", "seq": x["seq"], "payload": x["payload"]})
                    peer = sess.box[other[role]]
                    await self._send(ws, {"t": "peer", "state": "up" if peer.ws else "down"})
                    await self._send(peer.ws, {"t": "peer", "state": "up", "fresh": not resumed})
                    continue

                peer = sess.box[other[role]]
                sess.box[role].missed = 0
                if t == "ack":
                    self._ack(sess.box[role], int(m.get("seq", 0)))
                elif t == "data":
                    pl = m.get("payload")
                    if self.allowed_kinds is not None and not (isinstance(pl, dict) and pl.get("k") in self.allowed_kinds):
                        continue                       # hub calls relay signaling only; files and input never use the hub
                    if m.get("reliable"):
                        seq = peer.next_seq
                        peer.next_seq += 1
                        peer.log.append({"seq": seq, "payload": m.get("payload")})
                        if len(peer.log) > MAX_LOG:
                            peer.log.pop(0)
                        if self.max_log_bytes:
                            while len(peer.log) > 1 and sum(len(json.dumps(x["payload"])) for x in peer.log) > self.max_log_bytes:
                                peer.log.pop(0)
                        self.mark_dirty()
                        await self._send(peer.ws, {"t": "data", "seq": seq, "payload": m.get("payload")})
                    elif peer.ws is not None:
                        # volatile: skip when the receiver is not keeping up so frames never queue in front of pings
                        if peer.transport is None or peer.transport.get_write_buffer_size() < MAX_BUFFERED:
                            await self._send(peer.ws, {"t": "data", "seq": 0, "payload": m.get("payload")})
        finally:
            if sess is not None:
                box = sess.box[role]
                if box.ws is ws:
                    box.ws = box.transport = None
                    await self._send(sess.box[other[role]].ws, {"t": "peer", "state": "down"})
        return ws

    def _ack(self, box, seq):
        if box.log and box.log[0]["seq"] <= seq:
            box.log = [x for x in box.log if x["seq"] > seq]
            self.mark_dirty()

    async def heartbeat(self):
        while True:
            await asyncio.sleep(10)
            for s in list(self.sessions.values()):
                for r in ROLES:
                    b = s.box[r]
                    if b.ws is None:
                        continue
                    if b.missed >= MAX_MISSED:
                        await b.ws.close(code=4002, message=b"heartbeat")
                        continue
                    b.missed += 1
                    await self._send(b.ws, {"t": "ping"})
            for sid, s in list(self.sessions.items()):
                if time.time() - s.created > TOKEN_TTL:
                    del self.sessions[sid]
            for k in [k for k, f in self.fails.items() if f["until"] < time.time() and f["n"] == 0]:
                del self.fails[k]

    # ---- aiohttp app ------------------------------------------------------------------------
    def make_app(self, static_dir=None):
        app = web.Application()

        async def root(request):
            if request.headers.get("Upgrade", "").lower() == "websocket":
                return await self.ws_handler(request)
            if static_dir:
                return web.FileResponse(os.path.join(static_dir, "index.html"), headers={"Cache-Control": "no-store"})
            return web.Response(text="sawa signaling")

        app.router.add_get("/", root)
        app.router.add_get("/ws", self.ws_handler)
        if static_dir:
            app.router.add_static("/", static_dir, follow_symlinks=False)

        async def start(app):
            app["hb"] = asyncio.create_task(self.heartbeat())

        async def close_all(app):  # without this, shutting down waits ~60 s for open websockets to finish
            for sess in list(self.sessions.values()):
                for b in sess.box.values():
                    if b.ws is not None:
                        await b.ws.close(code=1001, message=b"server stopping")

        async def stop(app):
            app["hb"].cancel()
            self.flush()

        app.on_shutdown.append(close_all)

        app.on_startup.append(start)
        app.on_cleanup.append(stop)
        return app


async def serve(server, host, port, static_dir=None):
    runner = web.AppRunner(server.make_app(static_dir), shutdown_timeout=2.0)
    await runner.setup()
    site = web.TCPSite(runner, host, port)
    await site.start()
    return runner, site._server.sockets[0].getsockname()[1]


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--secret", default=os.environ.get("PAIR_SECRET") or secrets.token_urlsafe(16))
    ap.add_argument("--state", default=os.environ.get("PL_STATE"))
    ap.add_argument("--static")
    a = ap.parse_args()

    async def main():
        srv = SignalServer(a.secret, a.state)
        runner, port = await serve(srv, a.host, a.port, a.static)
        print(f"sawa on http://{a.host}:{port}", flush=True)
        print(f"Pair secret: {a.secret}", flush=True)
        await asyncio.Event().wait()

    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
