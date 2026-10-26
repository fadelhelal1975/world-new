"""Download manager: multi-connection, resumable, survives internet drops and app restarts.

- Servers that support Range get split into up to `conns` segments downloaded in parallel into one file.
  When a segment finishes early it takes half of the biggest remaining one (work stealing), so the last
  minutes of a download do not crawl on a single connection.
- Progress is saved next to the file (<name>.pldl.json) about once a second; after a crash, a pause or an
  app restart only the missing byte ranges are fetched.
- Network errors are retried forever with backoff (1 s -> 30 s) while the download is active.
"""
import asyncio
import json
import os
import re
import time
import uuid
from urllib.parse import unquote, urlparse

import aiohttp

from transfer import safe_name, unique_path

MIN_SPLIT = 1 << 20        # never create segments smaller than 1 MiB
READ = 64 * 1024
UA = "sawa-DM/1.0"


class Segment:
    def __init__(self, start, end, pos=None):
        self.start, self.end = start, end          # inclusive byte range
        self.pos = start if pos is None else pos    # next byte to write
        self.worker = None

    @property
    def left(self):
        return max(0, self.end - self.pos + 1)

    def to_json(self):
        return [self.start, self.end, self.pos]


class Download:
    def __init__(self, url, dest_dir, id_=None):
        self.id = id_ or uuid.uuid4().hex[:12]
        self.url, self.dest_dir = url, dest_dir
        self.name = self.path = None
        self.size = None            # None = unknown (no Content-Length)
        self.ranges = False
        self.segments = []
        self.state = "queued"       # queued | active | paused | done | error | canceled
        self.error = ""
        self.speed = 0.0
        self.created = time.time()
        self.retrying = False
        self._tasks = []
        self._last_bytes, self._last_t = 0, time.monotonic()

    @property
    def part(self):
        return self.path + ".pldl"

    @property
    def meta_path(self):
        return self.path + ".pldl.json"

    @property
    def done_bytes(self):
        if self.state == "done":
            return self.size or 0
        return sum(s.pos - s.start for s in self.segments)

    def info(self):
        size = self.size
        eta = (size - self.done_bytes) / self.speed if (size and self.speed > 1 and self.state == "active") else None
        return {"id": self.id, "url": self.url, "name": self.name, "path": self.path, "size": size,
                "done": self.done_bytes, "state": self.state, "error": self.error, "speed": round(self.speed),
                "eta": eta, "conns": sum(1 for s in self.segments if s.worker and s.left), "ranges": self.ranges,
                "retrying": self.retrying}

    def to_json(self):
        return {"id": self.id, "url": self.url, "dest_dir": self.dest_dir, "name": self.name, "path": self.path,
                "size": self.size, "ranges": self.ranges, "segments": [s.to_json() for s in self.segments],
                "state": self.state, "error": self.error, "created": self.created}


def _filename(resp, url):
    cd = resp.headers.get("Content-Disposition", "")
    m = re.search(r"filename\*\s*=\s*[^']*''([^;]+)", cd) or re.search(r'filename\s*=\s*"?([^";]+)"?', cd)
    if m:
        return safe_name(unquote(m.group(1).strip()))
    name = os.path.basename(urlparse(str(resp.url) or url).path)
    return safe_name(unquote(name) or "download")


class DownloadManager:
    def __init__(self, state_dir, default_dir, on_change=None, max_active=3, conns=8):
        self.state_dir, self.default_dir = state_dir, default_dir
        os.makedirs(state_dir, exist_ok=True)
        self.index_path = os.path.join(state_dir, "downloads.json")
        self.on_change = on_change or (lambda items: None)
        self.max_active, self.conns = max_active, conns
        self.items = {}
        self.session = None
        self._ticker = None

    # ---- lifecycle ---------------------------------------------------------------------------
    async def start(self):
        self.session = aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=15, sock_read=30), headers={"User-Agent": UA})
        self._load()
        self._ticker = asyncio.create_task(self._tick())
        self._schedule()

    async def close(self):
        for d in self.items.values():
            if d.state == "active":
                await self._halt(d)
                d.state = "queued"  # resumes automatically next time the app starts
        self._save()
        if self._ticker:
            self._ticker.cancel()
        if self.session:
            await self.session.close()

    def _load(self):
        try:
            data = json.load(open(self.index_path, encoding="utf-8"))
        except (OSError, ValueError):
            return
        for j in data:
            d = Download(j["url"], j["dest_dir"], j["id"])
            d.name, d.path, d.size, d.ranges = j["name"], j["path"], j["size"], j["ranges"]
            d.segments = [Segment(*s) for s in j["segments"]]
            d.state, d.error, d.created = j["state"], j.get("error", ""), j.get("created", time.time())
            if d.state == "active":
                d.state = "queued"
            if d.state in ("queued", "paused") and d.path and not os.path.exists(d.part):
                d.segments = []  # partial file vanished: start over
            self.items[d.id] = d

    def _save(self):
        tmp = self.index_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump([d.to_json() for d in self.items.values() if d.state != "canceled"], f)
        os.replace(tmp, self.index_path)
        for d in self.items.values():
            if d.state in ("active", "paused", "queued") and d.path and d.segments:
                try:
                    with open(d.meta_path, "w", encoding="utf-8") as f:
                        json.dump(d.to_json(), f)
                except OSError:
                    pass

    def list(self):
        return [d.info() for d in sorted(self.items.values(), key=lambda x: x.created, reverse=True)]

    def _changed(self):
        self.on_change(self.list())

    # ---- public API --------------------------------------------------------------------------
    def add(self, url, dest_dir=None):
        if urlparse(url).scheme not in ("http", "https"):
            raise ValueError("only http and https links are supported")
        d = Download(url, dest_dir or self.default_dir)
        self.items[d.id] = d
        self._save()
        self._schedule()
        self._changed()
        return d.id

    async def pause(self, id_):
        d = self.items[id_]
        if d.state in ("active", "queued"):
            await self._halt(d)
            d.state, d.speed = "paused", 0
            self._save()
            self._schedule()
            self._changed()

    def resume(self, id_):
        d = self.items[id_]
        if d.state in ("paused", "error"):
            d.state, d.error = "queued", ""
            self._schedule()
            self._changed()

    async def cancel(self, id_):
        d = self.items.pop(id_)
        await self._halt(d)
        d.state = "canceled"
        for p in (d.part, d.meta_path) if d.path else ():
            try:
                os.remove(p)
            except OSError:
                pass
        self._save()
        self._schedule()
        self._changed()

    def remove(self, id_):
        """Forget a finished/failed entry (the downloaded file is kept)."""
        d = self.items.get(id_)
        if d and d.state in ("done", "error"):
            del self.items[id_]
            self._save()
            self._changed()

    # ---- scheduling ----------------------------------------------------------------------------
    def _schedule(self):
        active = sum(1 for d in self.items.values() if d.state == "active")
        for d in sorted(self.items.values(), key=lambda x: x.created):
            if active >= self.max_active:
                break
            if d.state == "queued":
                d.state = "active"
                active += 1
                d._tasks = [asyncio.create_task(self._run(d))]

    async def _halt(self, d):
        tasks = list(d._tasks)
        for s in d.segments:
            if s.worker:
                tasks.append(s.worker)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for s in d.segments:
            s.worker = None
        d._tasks = []

    async def _tick(self):
        while True:
            await asyncio.sleep(1)
            now = time.monotonic()
            for d in self.items.values():
                if d.state == "active":
                    b = d.done_bytes
                    inst = (b - d._last_bytes) / max(now - d._last_t, 1e-3)
                    d.speed = inst if d.speed == 0 else d.speed * 0.6 + inst * 0.4
                    d._last_bytes, d._last_t = b, now
            if any(d.state == "active" for d in self.items.values()):
                self._save()
                self._changed()

    # ---- the actual download ---------------------------------------------------------------------
    async def _probe(self, d):
        async with self.session.get(d.url, headers={"Range": "bytes=0-0"}, allow_redirects=True) as r:
            if r.status >= 400:
                raise aiohttp.ClientResponseError(r.request_info, r.history, status=r.status, message=r.reason)
            if not d.name:
                d.name = _filename(r, d.url)
            cr = r.headers.get("Content-Range", "")
            m = re.match(r"bytes \d+-\d+/(\d+)", cr)
            if r.status == 206 and m:
                d.size, d.ranges = int(m.group(1)), True
            else:
                d.ranges = False
                cl = r.headers.get("Content-Length")
                d.size = int(cl) if cl and cl.isdigit() else None

    async def _run(self, d):
        try:
            while True:  # the probe also waits out internet outages
                try:
                    if not d.path:
                        await self._probe(d)
                        os.makedirs(d.dest_dir, exist_ok=True)
                        d.path = unique_path(d.dest_dir, d.name)
                    elif not d.segments and d.size is None:
                        await self._probe(d)
                    break
                except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
                    if isinstance(e, aiohttp.ClientResponseError) and 400 <= e.status < 500 and e.status != 429:
                        raise
                    d.retrying, d.error = True, f"waiting for network ({type(e).__name__})"
                    self._changed()
                    await asyncio.sleep(5)
            d.retrying, d.error = False, ""

            if not d.segments:
                if d.ranges and d.size:
                    n = max(1, min(self.conns, d.size // MIN_SPLIT))
                    step = d.size // n
                    d.segments = [Segment(i * step, (d.size - 1) if i == n - 1 else (i + 1) * step - 1) for i in range(n)]
                else:
                    d.segments = [Segment(0, (d.size - 1) if d.size else 2**62)]
                with open(d.part, "wb") as f:
                    if d.size:
                        f.truncate(d.size)  # preallocate so parallel writers can seek anywhere
            elif not d.ranges:
                # no Range support: a partial file cannot be continued
                d.segments = [Segment(0, (d.size - 1) if d.size else 2**62)]
                open(d.part, "wb").close()
            self._save()
            d._last_bytes, d._last_t = d.done_bytes, time.monotonic()

            while True:
                for s in d.segments:
                    if s.left and not s.worker:
                        s.worker = asyncio.create_task(self._fetch(d, s))
                workers = [s.worker for s in d.segments if s.worker]
                if not workers:
                    break
                done, _ = await asyncio.wait(workers, return_when=asyncio.FIRST_COMPLETED)
                for t in done:
                    t.result()  # re-raise fatal errors
                for s in d.segments:
                    if s.worker in done:
                        s.worker = None
                if d.ranges:
                    self._steal(d)
                if not d.ranges and d.size is None and all(s.worker is None for s in d.segments):
                    break  # unknown length stream finished at EOF

            if d.size is None:
                d.size = d.segments[0].pos
            os.replace(d.part, d.path)
            try:
                os.remove(d.meta_path)
            except OSError:
                pass
            d.state, d.speed, d.error = "done", 0, ""
        except asyncio.CancelledError:
            raise
        except Exception as e:
            d.state, d.speed, d.error = "error", 0, f"{type(e).__name__}: {e}"
            await self._halt_workers(d)
        finally:
            if d.state != "active":
                self._save()
                self._schedule()
                self._changed()

    async def _halt_workers(self, d):
        ws = [s.worker for s in d.segments if s.worker]
        for t in ws:
            t.cancel()
        await asyncio.gather(*ws, return_exceptions=True)
        for s in d.segments:
            s.worker = None

    def _steal(self, d):
        """Give idle connection slots half of the largest remaining segment."""
        busy = sum(1 for s in d.segments if s.worker)
        while busy < self.conns:
            big = max((s for s in d.segments if s.worker), key=lambda s: s.left, default=None)
            if not big or big.left < 2 * MIN_SPLIT:
                return
            mid = big.pos + big.left // 2
            new = Segment(mid, big.end)
            big.end = mid - 1
            d.segments.append(new)
            new.worker = asyncio.create_task(self._fetch(d, new))
            busy += 1

    async def _fetch(self, d, s):
        delay = 1
        while s.left:
            try:
                headers = {"Range": f"bytes={s.pos}-{s.end}"} if d.ranges else {}
                async with self.session.get(d.url, headers=headers, allow_redirects=True) as r:
                    if d.ranges and r.status != 206:
                        raise aiohttp.ClientPayloadError(f"server ignored Range (HTTP {r.status})")
                    if r.status >= 400:
                        raise aiohttp.ClientResponseError(r.request_info, r.history, status=r.status, message=r.reason)
                    with open(d.part, "r+b") as f:
                        f.seek(s.pos)
                        async for chunk in r.content.iter_chunked(READ):
                            room = s.end - s.pos + 1
                            if room <= 0:
                                break  # another worker took over the rest of this range
                            if len(chunk) > room:
                                chunk = chunk[:room]
                            f.write(chunk)
                            s.pos += len(chunk)
                            if d.retrying:
                                d.retrying, d.error = False, ""
                            delay = 1
                    if not d.ranges and d.size is None:
                        s.end = s.pos - 1  # EOF of an unknown-length stream
                        return
                    if s.left and not d.ranges:
                        raise aiohttp.ClientPayloadError("connection closed early")
            except asyncio.CancelledError:
                raise
            except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
                if isinstance(e, aiohttp.ClientResponseError) and 400 <= e.status < 500 and e.status not in (408, 429):
                    raise
                if not d.ranges:  # cannot continue mid-file: start this stream over
                    s.pos = s.start
                    open(d.part, "wb").close()
                d.retrying, d.error = True, f"reconnecting ({type(e).__name__})"
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30)
