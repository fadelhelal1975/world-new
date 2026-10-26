"""Runs the backend without a window and prints the UI URL, so the UI can be inspected in a normal browser tab."""
import asyncio
import os
import sys
import tempfile
import threading

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from backend import Backend, run_backend  # noqa: E402

# PL_UI_DATA keeps the throwaway profile in a known place (sandboxes and CI often block sqlite in the OS temp dir).
data_dir = os.environ.get("PL_UI_DATA") or tempfile.mkdtemp(prefix="plui-")
test = {"no_tunnel": True}
if os.environ.get("PL_UI_PORT"):
    test["port"] = int(os.environ["PL_UI_PORT"])
b = Backend(data_dir, test=test)


async def main():
    ready = asyncio.Event()
    t = asyncio.create_task(run_backend(b, ready))
    await ready.wait()
    url = f"http://127.0.0.1:{b.port}/?k={b.token}"
    print("UI " + url, flush=True)
    if os.environ.get("PL_UI_URL_FILE"):
        with open(os.environ["PL_UI_URL_FILE"], "w", encoding="utf-8") as f:
            f.write(url)
    await t

asyncio.run(main())
