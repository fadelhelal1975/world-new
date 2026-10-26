"""Local backend of the sawa app: serves the UI and does what a web page cannot.

The UI talks to it over one WebSocket (/bridge) that only accepts our own window: loopback only, a random
per-launch token, and an Origin check (so no other web page on this PC can drive the mouse or read files).

Requests  {id, op, ...}  -> replies {re: id, ok, result | error}
Events    {ev, ...}      (share state, file progress, downloads, fallback frames, messages for the peer)
"""
import asyncio
import concurrent.futures
import hmac
import io
import json
import os
import secrets
import socket
import sys

import qrcode
import qrcode.image.svg
from aiohttp import WSMsgType, web

import tunnel as tunnel_mod
from downloads import DownloadManager
from fallback import FrameGrabber
from inputctl import Injector
from signal_server import SignalServer, serve
from transfer import Transfers

HOME = os.path.expanduser("~")
APP_DIR = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
UI_DIR = os.path.join(APP_DIR, "ui")
DEFAULT_SETTINGS = {"password": "", "allow_control": True, "allow_files": True, "access": "internet",
                    "download_dir": os.path.join(HOME, "Downloads"), "connections": 8, "lan_also": True}
APP_VERSION = "2.1.2"


def app_config(data_dir):
    """Branding and the default Hub address. A deployment sets PL_HUB_URL (or drops config.json next to the exe /
    in the data folder) once; the UI then never asks the user to type a server address."""
    cfg = {"brand": "sawa", "hub": "", "version": APP_VERSION, "turn": False}
    for path in (os.path.join(data_dir, "config.json"), os.path.join(APP_DIR, "config.json")):
        try:
            with open(path, encoding="utf-8") as f:
                cfg.update({k: v for k, v in json.load(f).items() if k in cfg})
            break
        except (OSError, ValueError):
            pass
    cfg["hub"] = os.environ.get("PL_HUB_URL") or cfg.get("hub") or ""
    cfg["brand"] = os.environ.get("PL_BRAND") or cfg.get("brand") or "sawa"
    return cfg


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent; picks the outward interface
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


class Backend:
    def __init__(self, data_dir, test=None):
        self.data_dir = data_dir
        self.test = test or {}
        os.makedirs(data_dir, exist_ok=True)
        self.token = secrets.token_urlsafe(24)
        self.port = None
        self.window = None  # pywebview window, set by main.py (file dialogs)
        self.clients = set()
        self.settings = dict(DEFAULT_SETTINGS)
        self._load_settings()
        root = os.path.join(HOME, "sawa")
        for old, new in ((os.path.join(HOME, "PersistLink"), root),
                         (os.path.join(self.settings["download_dir"], "PersistLink"),
                          os.path.join(self.settings["download_dir"], "sawa"))):
            if os.path.isdir(old) and not os.path.exists(new):
                try:
                    os.rename(old, new)
                except OSError:
                    pass
        self.folders = {"share": os.path.join(root, "share"), "received": os.path.join(root, "received"),
                        "incoming": os.path.join(self.settings["download_dir"], "sawa"),
                        "downloads": self.settings["download_dir"]}
        self.injector = Injector()
        self.ft = {
            "host": Transfers(self.folders["received"], os.path.join(data_dir, "partial-in"), self.folders["share"],
                              on_event=lambda e: self.emit({"ev": "ft-progress", "role": "host", **e})),
            "controller": Transfers(self.folders["incoming"], os.path.join(data_dir, "partial-out"), None,
                                    on_event=lambda e: self.emit({"ev": "ft-progress", "role": "controller", **e})),
        }
        for role, t in self.ft.items():
            t.send = self._peer_sender(role)
        self.dm = DownloadManager(os.path.join(data_dir, "downloads"), self.settings["download_dir"],
                                  on_change=lambda items: self.emit({"ev": "downloads", "items": items}),
                                  conns=int(self.settings.get("connections", 8)))
        self.share = None
        self.grabber = FrameGrabber()
        self._grab_pool = concurrent.futures.ThreadPoolExecutor(1)  # mss handles are per thread
        self._fallback_task = None

    # ---- settings ----------------------------------------------------------------------------
    @property
    def _settings_path(self):
        return os.path.join(self.data_dir, "settings.json")

    def _load_settings(self):
        try:
            self.settings.update(json.load(open(self._settings_path, encoding="utf-8")))
        except (OSError, ValueError):
            pass

    def _save_settings(self):
        with open(self._settings_path, "w", encoding="utf-8") as f:
            json.dump(self.settings, f, ensure_ascii=False, indent=1)

    # ---- events to the UI -----------------------------------------------------------------------
    def emit(self, ev):
        data = json.dumps(ev)
        for ws in list(self.clients):
            if not ws.closed:
                asyncio.ensure_future(ws.send_str(data))

    def _peer_sender(self, role):
        async def send(payload):  # the UI forwards it to the peer (data channel or signaling relay)
            self.emit({"ev": "peer-send", "role": role, "payload": payload})
        return send

    # ---- http ------------------------------------------------------------------------------------
    def make_app(self):
        @web.middleware
        async def no_cache(request, handler):
            resp = await handler(request)
            resp.headers["Cache-Control"] = "no-store"  # UI files change with updates: never serve a stale copy
            return resp

        app = web.Application(middlewares=[no_cache])
        app.router.add_get("/", self.index)
        app.router.add_get("/bridge", self.bridge)
        app.router.add_static("/ui/", UI_DIR, follow_symlinks=False)
        app.on_startup.append(self._startup)
        app.on_cleanup.append(self._cleanup)
        return app

    async def index(self, request):
        return web.FileResponse(os.path.join(UI_DIR, "index.html"), headers={"Cache-Control": "no-store"})

    async def _startup(self, app):
        await self.dm.start()

    async def _cleanup(self, app):
        await self.stop_share()
        await self.dm.close()

    async def bridge(self, request):
        origin = request.headers.get("Origin", "")
        if not hmac.compare_digest(request.query.get("k", ""), self.token) or origin != f"http://127.0.0.1:{self.port}":
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(max_msg_size=32 * 1024 * 1024)
        await ws.prepare(request)
        self.clients.add(ws)
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                req = json.loads(msg.data)
                asyncio.ensure_future(self._dispatch(ws, req))
        finally:
            self.clients.discard(ws)
        return ws

    async def _dispatch(self, ws, req):
        op = req.get("op", "")
        reply = {"re": req.get("id")}
        try:
            fn = getattr(self, "op_" + op.replace(".", "_"), None)
            if fn is None:
                raise ValueError("unknown op " + op)
            reply.update(ok=True, result=await fn(req))
        except Exception as e:
            reply.update(ok=False, error=f"{type(e).__name__}: {e}")
        if req.get("id") is not None and not ws.closed:
            await ws.send_str(json.dumps(reply))

    # ---- ops: general ----------------------------------------------------------------------------
    def _seed(self):
        """Optional first-run setup dropped next to the settings: {"hub": url, "name": ..., "contacts": [{"id", "name"}]}.
        Used once, only while this install has no account yet, so a new install can be ready without typing."""
        try:
            return json.load(open(os.path.join(self.data_dir, "hub_seed.json"), encoding="utf-8"))
        except (OSError, ValueError):
            return None

    async def op_hello(self, req):
        return {"settings": self.settings, "folders": self.folders, "share": self._share_info(),
                "downloads": self.dm.list(), "test": self.test, "seed": self._seed(),
                "config": app_config(self.data_dir),
                "cloudflared": bool(tunnel_mod.find_cloudflared(APP_DIR))}

    async def op_settings_set(self, req):
        allowed = set(DEFAULT_SETTINGS)
        for k, v in req.get("values", {}).items():
            if k in allowed:
                self.settings[k] = v
        if self.settings["password"] and len(self.settings["password"]) < 8:
            raise ValueError("password must be at least 8 characters")
        self._save_settings()
        return self.settings

    async def op_qr(self, req):
        img = qrcode.make(req["text"], image_factory=qrcode.image.svg.SvgPathImage, box_size=8, border=2)
        buf = io.BytesIO()
        img.save(buf)
        return buf.getvalue().decode()

    async def op_open(self, req):
        what = req.get("what")
        if what in self.folders:
            os.makedirs(self.folders[what], exist_ok=True)
            os.startfile(self.folders[what])
        elif what == "file":  # only files this app produced (finished downloads / received files)
            path = os.path.abspath(req.get("path", ""))
            ok_roots = [os.path.abspath(p) for p in self.folders.values()]
            if not any(path.startswith(r + os.sep) for r in ok_roots) or not os.path.exists(path):
                raise ValueError("not a file managed by sawa")
            os.startfile(os.path.dirname(path) if req.get("folder") else path)
        else:
            raise ValueError("unknown folder")

    async def op_test_code_write(self, req):
        if self.test.get("code_out"):
            with open(self.test["code_out"], "w") as f:
                f.write(req["code"])

    async def op_test_code_write_lan(self, req):
        if self.test.get("code_out_lan"):
            with open(self.test["code_out_lan"], "w") as f:
                f.write(req["code"])

    async def op_test_code_read(self, req):
        p = self.test.get("auto_connect")
        return open(p).read().strip() if p and os.path.exists(p) else None

    async def op_test_report(self, req):
        print("TEST " + json.dumps(req.get("data")), flush=True)
        if self.test.get("exit_on_report") and self.window:
            asyncio.get_running_loop().call_later(0.5, self.window.destroy)

    # ---- ops: sharing (host) ---------------------------------------------------------------------
    def _share_info(self):
        s = self.share
        if not s:
            return {"state": "off"}
        return {"state": "ready" if (s["public"] or s["mode"] != "internet") else "starting", "mode": s["mode"],
                "local": f"ws://127.0.0.1:{s['port']}", "public": s["public"], "secret": s["secret"],
                "lan": s.get("lan"), "error": s.get("error"), "call": s.get("call", False)}

    async def op_share_start(self, req):
        if self.share:
            return self._share_info()
        secret = self.settings["password"] or secrets.token_urlsafe(12)
        if len(secret) < 16:
            secret = (secret + "-" + secrets.token_urlsafe(12)) if not self.settings["password"] else secret.ljust(16, "*")
        mode = req.get("mode") or self.settings["access"]
        if self.test.get("no_tunnel"):
            mode = "local"
        srv = SignalServer(secret)
        # Internet mode also listens on the local network, so a phone on the same Wi-Fi gets a code at once instead of
        # waiting 10-25 s for the new tunnel name to reach DNS. The secret in the code is still required.
        lan_too = mode == "internet" and bool(self.settings.get("lan_also", True))
        bind = "0.0.0.0" if (mode == "lan" or lan_too) else "127.0.0.1"
        runner, port = await serve(srv, bind, 0)
        self.share = {"server": srv, "runner": runner, "port": port, "secret": secret, "mode": mode,
                      "public": None, "tunnel": None, "lan": f"ws://{lan_ip()}:{port}" if lan_too else None,
                      "call": bool(req.get("call"))}   # call-only: no screen, no remote input
        if mode == "internet":
            exe = tunnel_mod.find_cloudflared(APP_DIR)
            if not exe:
                self.share["error"] = "cloudflared.exe not found: use local network mode"
            else:
                def on_url(url):
                    self.share["public"] = url.replace("https://", "wss://") if url else None
                    self.emit({"ev": "share", **self._share_info()})
                self.share["tunnel"] = tunnel_mod.Tunnel(exe, port, on_url)
                self.share["tunnel"].start()
        elif mode == "lan":
            self.share["public"] = f"ws://{lan_ip()}:{port}"
        self.emit({"ev": "share", **self._share_info()})
        return self._share_info()

    async def stop_share(self):
        s, self.share = self.share, None
        if not s:
            return
        await self.op_fallback_stop({})
        self.injector.release_all()
        if s["tunnel"]:
            await s["tunnel"].stop()
        await s["runner"].cleanup()
        self.emit({"ev": "share", "state": "off"})

    async def op_share_call(self, req):
        """Host toggles screen sharing during a session: call=True -> call only (no screen, no remote input)."""
        if not self.share:
            return
        self.share["call"] = bool(req.get("call"))
        if self.share["call"]:
            await self.op_fallback_stop({})
            self.injector.release_all()
        self.emit({"ev": "share", **self._share_info()})

    async def op_share_stop(self, req):
        await self.stop_share()

    async def op_panic(self, req):
        """Panic button: end everything at once. Share/tunnel/relay stop, injected keys and buttons are released."""
        await self.stop_share()
        self.injector.release_all()
        return {"ok": True}

    # ---- ops: remote control (host) ----------------------------------------------------------------
    async def op_input(self, req):
        if self.share and self.settings["allow_control"] and not self.share.get("call"):
            self.injector.apply(req["payload"])

    async def op_input_release(self, req):
        self.injector.release_all()

    async def op_fallback_start(self, req):
        if self._fallback_task or not self.share or self.share.get("call"):
            return
        self.grabber.reset()
        self._fallback_task = asyncio.create_task(self._fallback_loop(float(req.get("fps", 8))))

    async def op_fallback_stop(self, req):
        if self._fallback_task:
            self._fallback_task.cancel()
            self._fallback_task = None

    async def _fallback_loop(self, fps):
        loop = asyncio.get_running_loop()
        while True:
            t0 = loop.time()
            frame = await loop.run_in_executor(self._grab_pool, self.grabber.grab)
            if frame:
                w, h, jpg = frame
                self.emit({"ev": "frame", "w": w, "h": h, "jpg": jpg})
            await asyncio.sleep(max(0, 1 / fps - (loop.time() - t0)))

    # ---- ops: file transfer (both roles) --------------------------------------------------------------
    async def op_ft(self, req):
        role = req["role"]
        if role == "host" and not self.settings["allow_files"]:
            return
        await self.ft[role].handle(req["payload"])

    async def op_ft_resume(self, req):
        await self.ft[req["role"]].resume()

    async def op_ft_pick(self, req):
        """Native file dialog; the chosen paths never come from the peer."""
        import webview
        loop = asyncio.get_running_loop()
        paths = await loop.run_in_executor(None, lambda: self.window.create_file_dialog(
            webview.FileDialog.OPEN, allow_multiple=True))
        ids = []
        for p in paths or []:
            ids.append(await self.ft[req["role"]].send_local(p))
        return ids

    async def op_ft_send_paths(self, req):
        """Drag and drop: pywebview gives real paths of files dropped on the window."""
        ids = []
        for p in req.get("paths", []):
            if os.path.isfile(p):
                ids.append(await self.ft[req["role"]].send_local(p))
        return ids

    async def op_ft_share_list(self, req):
        return self.ft["host"].list_share()

    # ---- ops: downloads ---------------------------------------------------------------------------------
    async def op_dl_add(self, req):
        return self.dm.add(req["url"].strip())

    async def op_dl_pause(self, req):
        await self.dm.pause(req["id"])

    async def op_dl_resume(self, req):
        self.dm.resume(req["id"])

    async def op_dl_cancel(self, req):
        await self.dm.cancel(req["id"])

    async def op_dl_remove(self, req):
        self.dm.remove(req["id"])

    async def op_dl_list(self, req):
        return self.dm.list()


async def run_backend(backend, ready):
    runner = web.AppRunner(backend.make_app())
    await runner.setup()
    # A fixed port keeps the page origin (and with it the saved account, contacts and call log in localStorage) the same on
    # every launch; a random port gave a new empty origin each time. Falls back to a random port if it is taken.
    want = int(backend.test.get("port") or (0 if backend.test else 47821))
    site = web.TCPSite(runner, "127.0.0.1", want)
    try:
        await site.start()
    except OSError:
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
    backend.port = site._server.sockets[0].getsockname()[1]
    ready.set()
    try:
        await asyncio.Event().wait()
    finally:
        await runner.cleanup()
