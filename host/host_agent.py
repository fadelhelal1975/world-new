"""sawa host agent: streams this PC's screen and applies remote input.

Usage:  python host_agent.py --url ws://127.0.0.1:8080 --secret <PAIR_SECRET>
Stop locally with Ctrl+C. Add --view-only to stream without accepting input.
"""
import argparse
import asyncio
import base64
import ctypes
import hashlib
import io
import json
import time

import mss
import pyautogui
import websockets
from PIL import Image

import transfer
import winput

ctypes.windll.user32.SetProcessDPIAware()  # real pixel coordinates on scaled displays
pyautogui.FAILSAFE = False
pyautogui.PAUSE = 0

BUTTONS = {0: "left", 1: "middle", 2: "right"}


def grab_jpeg(sct, max_w, quality):
    shot = sct.grab(sct.monitors[1])
    img = Image.frombuffer("RGB", shot.size, shot.bgra, "raw", "BGRX", 0, 1)
    if img.width > max_w:
        img = img.resize((max_w, round(img.height * max_w / img.width)), Image.BILINEAR)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality)
    return buf.getvalue(), shot.size, img.size


def apply_input(p, screen):
    w, h = screen
    k = p.get("k")
    if k == "mouse":
        x, y = int(p["x"] * w), int(p["y"] * h)
        t = p["type"]
        btn = BUTTONS.get(p.get("button", 0), "left")
        if t == "move":
            pyautogui.moveTo(x, y)
        elif t == "down":
            pyautogui.mouseDown(x, y, button=btn)
        elif t == "up":
            pyautogui.mouseUp(x, y, button=btn)
        elif t == "wheel":
            pyautogui.scroll(int(-p["dy"]))
    elif k == "key":
        winput.key_event(p["key"], bool(p["down"]))


class Host:
    def __init__(self, a):
        self.a = a
        self.token = None
        self.last_seq = 0
        self.peer_up = False
        self.screen = (1920, 1080)
        self.ft = transfer.Transfers()
        print(f"file transfer folders: {transfer.BASE} (share/ = downloadable, received/ = uploads)")

    async def run(self):
        attempts = 0
        while True:
            try:
                async with websockets.connect(self.a.url, max_size=16 * 2**20) as ws:
                    await self.session(ws)
                    attempts = 0
            except (OSError, websockets.ConnectionClosed) as e:
                print(f"link down ({type(e).__name__})")
            self.peer_up = False
            delay = min(2**attempts, 30)
            attempts += 1
            print(f"reconnecting in {delay}s")
            await asyncio.sleep(delay)

    async def session(self, ws):
        hello = {"t": "hello", "role": "host"}
        hello.update({"token": self.token, "lastSeq": self.last_seq} if self.token else {"secret": self.a.secret})
        await ws.send(json.dumps(hello))

        async def send_reliable(payload):
            await ws.send(json.dumps({"t": "data", "payload": payload, "reliable": True}))

        self.ft.send = send_reliable
        streamer = asyncio.create_task(self.stream(ws))
        try:
            async for raw in ws:
                m = json.loads(raw)
                t = m["t"]
                if t == "welcome":
                    self.token = m["token"]
                    print(("resumed" if m["resumed"] else "connected") + f"  session={m['sessionId']}")
                elif t == "ping":
                    await ws.send('{"t":"pong"}')
                elif t == "peer":
                    self.peer_up = m["state"] == "up"
                    if not self.peer_up:
                        winput.release_all()  # never leave Ctrl/Shift stuck when the controller drops
                    print("controller", "connected" if self.peer_up else "away -> standby (no streaming)")
                    if self.peer_up and not self.a.view_only:
                        await self.ft.resume()
                elif t == "error":
                    print("server error:", m["reason"])
                    if "token" in m["reason"]:
                        self.token = None
                elif t == "data":
                    if m["seq"]:
                        self.last_seq = max(self.last_seq, m["seq"])
                        await ws.send(json.dumps({"t": "ack", "seq": m["seq"]}))
                    p = m["payload"]
                    if not self.a.view_only and isinstance(p, dict):
                        try:
                            if str(p.get("k", "")).startswith("ft-"):
                                await self.ft.handle(p)
                            else:
                                apply_input(p, self.screen)
                        except websockets.ConnectionClosed:
                            raise
                        except Exception as e:
                            print("input/transfer error:", repr(e))
        finally:
            streamer.cancel()
            winput.release_all()

    async def stream(self, ws):
        loop = asyncio.get_running_loop()
        interval = 1 / self.a.fps
        last_hash = None
        with mss.mss() as sct:
            while True:
                t0 = time.monotonic()
                if self.peer_up:  # standby when nobody is watching
                    jpg, self.screen, size = await loop.run_in_executor(None, grab_jpeg, sct, self.a.max_width, self.a.quality)
                    h = hashlib.md5(jpg).digest()
                    if h != last_hash:
                        last_hash = h
                        msg = {"k": "frame", "w": size[0], "h": size[1], "jpg": base64.b64encode(jpg).decode()}
                        await ws.send(json.dumps({"t": "data", "payload": msg, "reliable": False}))
                else:
                    last_hash = None  # force a full frame when the controller returns
                await asyncio.sleep(max(0, interval - (time.monotonic() - t0)))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="ws://127.0.0.1:8080")
    ap.add_argument("--secret", required=True)
    ap.add_argument("--fps", type=float, default=8)
    ap.add_argument("--max-width", type=int, default=1280)
    ap.add_argument("--quality", type=int, default=55)
    ap.add_argument("--view-only", action="store_true")
    args = ap.parse_args()
    try:
        asyncio.run(Host(args).run())
    except KeyboardInterrupt:
        print("stopped")
