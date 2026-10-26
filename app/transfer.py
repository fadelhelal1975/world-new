"""Resumable file transfer, Python side (protocol: ui/ft.js). Used by both app roles:

- host:       receives uploads into `recv_dir`, serves only files inside `share_dir` on request
- controller: receives downloads into `recv_dir`, sends files the local user picked (never paths from the peer)
In-progress data lives in `partial_dir`, so a transfer resumes from the last byte after any link drop.
"""
import base64
import hashlib
import os
import re
import shutil

CHUNK = 128 * 1024
WINDOW = 8
MAX_SIZE = 50 * 2**30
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
    def __init__(self, recv_dir, partial_dir, share_dir=None, on_event=None):
        self.recv_dir, self.partial_dir, self.share_dir = recv_dir, partial_dir, share_dir
        for d in (recv_dir, partial_dir, share_dir):
            if d:
                os.makedirs(d, exist_ok=True)
        self.send = None                       # async callable(payload) -> to the peer
        self.on_event = on_event or (lambda e: None)  # progress for the local UI
        self.incoming = {}
        self.finished = {}
        self.outgoing = {}

    # ---- dispatch of messages from the peer -----------------------------------------------
    async def handle(self, p):
        k = p.get("k")
        if k == "ft-offer":
            await self._on_offer(p)
        elif k == "ft-chunk":
            await self._on_chunk(p)
        elif k == "ft-list":
            await self.send({"k": "ft-files", "files": self.list_share()})
        elif k == "ft-get":
            await self._on_get(p)
        elif k in ("ft-accept", "ft-ack", "ft-complete", "ft-reject"):
            await self._on_reply(p)

    def list_share(self):
        if not self.share_dir:
            return []
        return [{"name": f, "size": os.path.getsize(os.path.join(self.share_dir, f))}
                for f in sorted(os.listdir(self.share_dir)) if os.path.isfile(os.path.join(self.share_dir, f))]

    async def resume(self):
        """Link is back: re-offer unfinished sends; the receiver answers with how much it already has."""
        for o in list(self.outgoing.values()):
            if not o.done:
                await self.send({"k": "ft-offer", "id": o.id, "name": o.name, "size": o.size})

    def _progress(self, direction, id_, name, done, size, state="active", path=None):
        self.on_event({"dir": direction, "id": id_, "name": name, "done": done, "size": size, "state": state, "path": path})

    # ---- receiving -------------------------------------------------------------------------
    def _part(self, id_):
        return os.path.join(self.partial_dir, id_ + ".part")

    async def _reject(self, id_, reason):
        await self.send({"k": "ft-reject", "id": id_, "reason": reason})

    async def _on_offer(self, p):
        id_, size = str(p.get("id", "")), p.get("size")
        if not ID_RE.match(id_) or not isinstance(size, int) or size < 0 or size > MAX_SIZE:
            return await self._reject(id_, "bad offer")
        if id_ in self.finished:
            return await self.send(self.finished[id_])
        part = self._part(id_)
        written = os.path.getsize(part) if os.path.exists(part) else 0
        if written > size:
            os.truncate(part, 0)
            written = 0
        if shutil.disk_usage(self.partial_dir).free < size - written + 100 * 2**20:
            return await self._reject(id_, "not enough disk space")
        if id_ not in self.incoming:
            self.incoming[id_] = {"name": safe_name(p.get("name", "file")), "size": size}
        info = self.incoming[id_]
        if size == 0 and not os.path.exists(part):
            open(part, "ab").close()
        self._progress("in", id_, info["name"], written, size)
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
            self._progress("in", id_, info["name"], written, info["size"])
            await self.send({"k": "ft-ack", "id": id_, "off": written})

    async def _finalize(self, id_):
        if id_ not in self.finished:
            info = self.incoming[id_]
            dest = unique_path(self.recv_dir, info["name"])
            os.replace(self._part(id_), dest)
            digest = sha256_of(dest)
            self.finished[id_] = {"k": "ft-complete", "id": id_, "ok": True, "size": info["size"], "sha256": digest}
            self._progress("in", id_, info["name"], info["size"], info["size"], "done", dest)
        await self.send(self.finished[id_])

    # ---- sending -----------------------------------------------------------------------------
    def _new_out(self, path, name):
        st = os.stat(path)
        id_ = hashlib.sha1(f"{os.path.abspath(path)}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:16]
        o = self.outgoing.get(id_)
        if not o or o.done:
            o = self.outgoing[id_] = Out(id_, path, name, st.st_size)
        return o

    async def send_local(self, path):
        """A file the local user picked (dialog / drag and drop)."""
        o = self._new_out(path, safe_name(os.path.basename(path)))
        self._progress("out", o.id, o.name, 0, o.size)
        await self.send({"k": "ft-offer", "id": o.id, "name": o.name, "size": o.size})
        return o.id

    async def _on_get(self, p):
        if not self.share_dir:
            return await self._reject("", "nothing is shared here")
        name = safe_name(p.get("name", ""))
        path = os.path.join(self.share_dir, name)
        if not os.path.isfile(path):
            return await self._reject("", "no such file in share folder")
        o = self._new_out(path, name)
        self._progress("out", o.id, o.name, 0, o.size)
        await self.send({"k": "ft-offer", "id": o.id, "name": name, "size": o.size})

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
            self._progress("out", o.id, o.name, o.size, o.size, "done")
            return
        elif k == "ft-reject":
            o.done = True
            self._progress("out", o.id, o.name, o.acked, o.size, "failed: " + str(p.get("reason", "")))
            return
        self._progress("out", o.id, o.name, o.acked, o.size)
        await self._pump(o)

    async def _pump(self, o):
        with open(o.path, "rb") as f:
            while not o.done and o.pos < o.size and o.pos - o.acked < CHUNK * WINDOW:
                f.seek(o.pos)
                data = f.read(min(CHUNK, o.size - o.pos))
                await self.send({"k": "ft-chunk", "id": o.id, "off": o.pos, "data": base64.b64encode(data).decode()})
                o.pos += len(data)
