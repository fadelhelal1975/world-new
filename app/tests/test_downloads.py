"""Download manager against a local HTTP server that is slow and drops connections on purpose.

Checks: parallel segments, byte-identical result, survives dropped connections, pause/resume, an app restart in
the middle (new manager instance picks the job up from disk and only fetches what is missing), servers without
Range support, and refusal of non-http links.
"""
import asyncio
import hashlib
import os
import random
import shutil
import sys
import tempfile

from aiohttp import web

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from downloads import DownloadManager  # noqa: E402

SIZE = 24 * 1024 * 1024
DATA = random.Random(7).randbytes(SIZE)
SHA = hashlib.sha256(DATA).hexdigest()
stats = {"requests": 0, "ranged": 0, "bytes": 0, "drops": 0}
cfg = {"drop_every": 0, "rate": 6 * 1024 * 1024}  # bytes/s per connection


async def file_handler(request):
    stats["requests"] += 1
    rng = request.headers.get("Range")
    start, end = 0, SIZE - 1
    status = 200
    if rng and request.match_info.get("mode") != "norange":
        a, b = rng.replace("bytes=", "").split("-")
        start, end = int(a), (int(b) if b else SIZE - 1)
        status = 206
        stats["ranged"] += 1
    resp = web.StreamResponse(status=status, headers={
        "Content-Length": str(end - start + 1), "Accept-Ranges": "bytes" if status == 206 else "none",
        "Content-Disposition": 'attachment; filename="big file.bin"'})
    if status == 206:
        resp.headers["Content-Range"] = f"bytes {start}-{end}/{SIZE}"
    await resp.prepare(request)
    pos, sent = start, 0
    while pos <= end:
        n = min(64 * 1024, end - pos + 1)
        await resp.write(DATA[pos:pos + n])
        pos += n
        sent += n
        stats["bytes"] += n
        if cfg["drop_every"] and sent >= cfg["drop_every"] and pos <= end:
            stats["drops"] += 1
            if request.match_info.get("mode") == "norange":
                cfg["drop_every"] = 0  # a deterministic drop at the same byte forever would never finish
            request.transport.close()  # simulate the internet dropping mid-transfer
            return resp
        await asyncio.sleep(n / cfg["rate"])
    return resp


def sha_file(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


async def wait_state(m, id_, states, timeout=60):
    for _ in range(int(timeout * 20)):
        it = next(i for i in m.list() if i["id"] == id_)
        if it["state"] in states:
            return it
        await asyncio.sleep(0.05)
    raise AssertionError(f"timeout waiting for {states}, last: {it}")


async def main():
    app = web.Application()
    app.router.add_get("/{mode}/file", file_handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    tmp = tempfile.mkdtemp(prefix="pldl-")
    state, out = os.path.join(tmp, "state"), os.path.join(tmp, "out")

    # 1) parallel + dropped connections
    cfg["drop_every"] = 2 * 1024 * 1024
    m = DownloadManager(state, out)
    await m.start()
    id1 = m.add(base + "/range/file")
    it = await wait_state(m, id1, ("done", "error"))
    assert it["state"] == "done", it
    assert sha_file(it["path"]) == SHA, "file differs"
    assert os.path.basename(it["path"]) == "big file.bin"
    assert stats["drops"] > 0 and stats["ranged"] > 8, stats
    overhead = stats["bytes"] / SIZE
    assert overhead < 1.15, f"resent too much after drops: {overhead:.2f}x"
    print(f"PASS parallel+drops: identical, {stats['ranged']} ranged requests, {stats['drops']} drops, {overhead:.2f}x bytes")

    # 2) pause / resume, then restart the manager mid-download
    cfg["drop_every"] = 0
    cfg["rate"] = 1024 * 1024
    stats.update(bytes=0)
    id2 = m.add(base + "/range/file")
    await wait_state(m, id2, ("active",))
    await asyncio.sleep(1.2)
    await m.pause(id2)
    it = next(i for i in m.list() if i["id"] == id2)
    paused_at = it["done"]
    await asyncio.sleep(0.5)
    assert next(i for i in m.list() if i["id"] == id2)["done"] == paused_at, "bytes moved while paused"
    m.resume(id2)
    await asyncio.sleep(1.2)
    await m.close()  # app quits mid-download
    cfg["rate"] = 8 * 1024 * 1024
    m2 = DownloadManager(state, out)  # app starts again
    await m2.start()
    it = await wait_state(m2, id2, ("done", "error"))
    assert it["state"] == "done" and sha_file(it["path"]) == SHA, it
    assert stats["bytes"] / SIZE < 1.15, f"restart re-downloaded too much: {stats['bytes'] / SIZE:.2f}x"
    assert it["path"].endswith("big file (1).bin"), it["path"]
    print(f"PASS pause/resume/restart: identical, paused at {paused_at // 1024} KiB, total {stats['bytes'] / SIZE:.2f}x bytes")

    # 3) server without Range support, with a drop: must restart the stream and still be correct
    cfg["drop_every"] = 5 * 1024 * 1024
    stats.update(drops=0)
    id3 = m2.add(base + "/norange/file")
    it = await wait_state(m2, id3, ("done", "error"))
    cfg["drop_every"] = 0
    assert it["state"] == "done" and sha_file(it["path"]) == SHA and not it["ranges"], it
    print(f"PASS no-Range server: identical after {stats['drops']} drop(s) (restarted stream)")

    # 4) refusals
    for bad in ("file:///C:/Windows/win.ini", "ftp://x/y", "javascript:alert(1)"):
        try:
            m2.add(bad)
            raise AssertionError("accepted " + bad)
        except ValueError:
            pass
    print("PASS refuses non-http(s) links")

    await m2.close()
    await runner.cleanup()
    shutil.rmtree(tmp, ignore_errors=True)


asyncio.run(main())
