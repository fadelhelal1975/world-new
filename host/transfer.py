"""Resumable file transfer, host side (protocol: server/public/ft.js).

Everything lives under ~/sawa (override with PERSISTLINK_HOME):
  share/     files the controller may download (and nothing else on this PC)
  received/  finished uploads
  partial/   in-progress uploads, kept so a transfer resumes from the last byte
"""
import base64
import hashlib
import os
import re
import shutil

BASE = os.environ.get("PERSISTLINK_HOME") or os.path.join(os.path.expanduser("~"), "sawa")
SHARE, RECEIVED, PARTIAL = (os.path.join(BASE, d) for d in ("share", "received", "partial"))
CHUNK = 128 * 1024
WINDOW = 8
MAX_SIZE = 20 * 2**30
ID_RE = re.compile(r"^[0-9a-f]{8,64}$")
RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {f"LPT{i}" for i in range(1, 10)}


def safe_name(name):
    name = os.path.basename(str(name).replace("\\", "/"))
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    if not name:
        name = "file"
    if os.path.splitext(name)[0].upper() in RESERVED:
        name = "_" + name
    return name[:200]


def unique_path(folder, name):
    stem, ext = os.path.splitext(name)
    path, n = os.path.join(folder, name), 1
    while os.path.exists(path):
        path = os.path.join(folder, f"{stem} ({n}){ext}")
        n += 1
    return path


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


class Out:
    def __init__(self, id_, path, name, size):
        self.id, self.path, self.name, self.size = id_, path, name, size
        self.pos = self.acked = 0
        self.done = False


class Transfers:
    def __init__(self):
        for d in (SHARE, RECEIVED, PARTIAL):
            os.makedirs(d, exist_ok=True)
        self.send = None  # async callable(payload), set per connection by the host agent
        self.incoming = {}  # id -> {name, size}
        self.finished = {}  # id -> complete message, so duplicates get the same answer
        self.outgoing = {}

    # ---- dispatch -------------------------------------------------------------------------
    async def handle(self, p):
        k = p.get("k")
        if k == "ft-offer":
            await self._on_offer(p)
        elif k == "ft-chunk":
            await self._on_chunk(p)
        elif k == "ft-list":
            files = [{"name": f, "size": os.path.getsize(os.path.join(SHARE, f))}
                     for f in sorted(os.listdir(SHARE)) if os.path.isfile(os.path.join(SHARE, f))]
            await self.send({"k": "ft-files", "files": files})
        elif k == "ft-get":
            await self._on_get(p)
        elif k in ("ft-accept", "ft-ack", "ft-complete", "ft-reject"):
            await self._on_reply(p)

    async def resume(self):
        """Link is back: re-offer unfinished downloads so the controller reports what it already has."""
        for o in list(self.outgoing.values()):
            if not o.done:
                await self.send({"k": "ft-offer", "id": o.id, "name": o.name, "size": o.size})

    # ---- host receives (upload from controller) ---------------------------------------------
    def _part(self, id_):
        return os.path.join(PARTIAL, id_ + ".part")

    async def _reject(self, id_, reason):
        print("transfer rejected:", reason)
        await self.send({"k": "ft-reject", "id": id_, "reason": reason})

    async def _on_offer(self, p):
        id_, size = str(p.get("id", "")), p.get("size")
        if not ID_RE.match(id_) or not isinstance(size, int) or size < 0 or size > MAX_SIZE:
            return await self._reject(id_, "bad offer")
        part = self._part(id_)
        written = os.path.getsize(part) if os.path.exists(part) else 0
        if written > size:
            os.truncate(part, 0)
            written = 0
        if shutil.disk_usage(BASE).free < size - written + 100 * 2**20:
            return await self._reject(id_, "not enough disk space on host")
        if id_ not in self.incoming:
            self.incoming[id_] = {"name": safe_name(p.get("name", "file")), "size": size}
            print(f"receiving {self.incoming[id_]['name']} ({size} bytes), already have {written}")
        if size == 0 and not os.path.exists(part):
            open(part, "ab").close()
        if written >= size:
            await self._finalize(id_)
        else:
            await self.send({"k": "ft-accept", "id": id_, "offset": written})

    async def _on_chunk(self, p):
        id_ = str(p.get("id", ""))
        if id_ in self.finished:
            return await self.send(self.finished[id_])
        info = self.incoming.get(id_)
        if not info:
            return
        part = self._part(id_)
        written = os.path.getsize(part) if os.path.exists(part) else 0
        data = base64.b64decode(p.get("data", ""))
        if p.get("off") == written and written + len(data) <= info["size"]:
            with open(part, "ab") as f:
                f.write(data)
            written += len(data)
        if written >= info["size"]:
            await self._finalize(id_)
        else:
            await self.send({"k": "ft-ack", "id": id_, "off": written})  # also nudges after dup/gap

    async def _finalize(self, id_):
        if id_ not in self.finished:
            info, part = self.incoming[id_], self._part(id_)
            dest = unique_path(RECEIVED, info["name"])
            os.replace(part, dest)
            digest = sha256_of(dest)
            self.finished[id_] = {"k": "ft-complete", "id": id_, "ok": True, "size": info["size"], "sha256": digest}
            print(f"received -> {dest}  sha256={digest[:12]}...")
        await self.send(self.finished[id_])

    # ---- host sends (download requested by controller) --------------------------------------
    async def _on_get(self, p):
        name = safe_name(p.get("name", ""))
        path = os.path.join(SHARE, name)
        if not os.path.isfile(path):
            return await self._reject("", "no such file in share folder")
        st = os.stat(path)
        id_ = hashlib.sha1(f"{name}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:16]
        o = self.outgoing[id_] = Out(id_, path, name, st.st_size)
        print(f"sending {name} ({st.st_size} bytes)")
        await self.send({"k": "ft-offer", "id": id_, "name": name, "size": o.size})

    async def _on_reply(self, p):
        o = self.outgoing.get(str(p.get("id", "")))
        if not o or o.done:
            return
        k = p["k"]
        if k == "ft-accept":
            o.pos = o.acked = min(int(p["offset"]), o.size)
        elif k == "ft-ack":
            o.acked = max(o.acked, int(p["off"]))
        elif k == "ft-complete":
            o.done = True
            print(f"sent {o.name}: controller confirmed {p.get('size')} bytes")
            return
        elif k == "ft-reject":
            o.done = True
            return
        await self._pump(o)

    async def _pump(self, o):
        with open(o.path, "rb") as f:
            while not o.done and o.pos < o.size and o.pos - o.acked < CHUNK * WINDOW:
                f.seek(o.pos)
                data = f.read(min(CHUNK, o.size - o.pos))
                await self.send({"k": "ft-chunk", "id": o.id, "off": o.pos,
                                 "data": base64.b64encode(data).decode()})
                o.pos += len(data)
