"""sawa desktop app entry point: local backend in a background thread, native window on the main thread."""
import argparse
import asyncio
import ctypes
import os
import shutil
import sys
import threading

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)  # per-monitor DPI: sharp UI, true pixel coordinates
except Exception:
    pass

from backend import Backend, run_backend  # noqa: E402
from native_window import configure, webview  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", default=os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "sawa"))
    ap.add_argument("--title", default="sawa")
    # automated end-to-end testing only
    for flag in ("auto-share", "no-tunnel", "fake-media", "no-inject", "exit-on-report", "mute-audio", "call-only", "auto-accept"):
        ap.add_argument("--test-" + flag, action="store_true")
    for opt in ("code-out", "code-out-lan", "auto-connect", "send-file", "hub", "name", "dial"):
        ap.add_argument("--test-" + opt)
    for opt in ("report-after", "call-after", "input-after", "send-file-after", "drop-after", "screen-after", "port"):
        ap.add_argument("--test-" + opt, type=float)
    a = ap.parse_args()
    old_dir = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "PersistLink")
    if a.data_dir.endswith(os.sep + "sawa") and not os.path.exists(a.data_dir) and os.path.isdir(old_dir):
        shutil.copytree(old_dir, a.data_dir)  # keep the old folder as a backup
    test = {k[5:]: v for k, v in vars(a).items() if k.startswith("test_") and v}

    backend = Backend(a.data_dir, test=test)
    ready = threading.Event()
    loop = asyncio.new_event_loop()
    main_task = {}

    def run():
        asyncio.set_event_loop(loop)
        main_task["t"] = loop.create_task(run_backend(backend, ready))
        try:
            loop.run_until_complete(main_task["t"])
        except asyncio.CancelledError:
            pass

    th = threading.Thread(target=run, daemon=True)
    th.start()
    ready.wait(15)

    origin = f"http://127.0.0.1:{backend.port}"
    configure(["--use-fake-device-for-media-stream"] if a.test_fake_media else [], [origin])
    window = webview.create_window(a.title, f"{origin}/?k={backend.token}", width=1240, height=820,
                                   min_size=(900, 600), background_color="#0D0D0D")
    backend.window = window

    def on_loaded():
        # drag and drop of files onto the window -> real paths (WebView2 alone would not give them)
        from webview.dom import DOMEventHandler

        def on_drop(e):
            files = e.get("dataTransfer", {}).get("files", [])
            paths = [f.get("pywebviewFullPath") for f in files if f.get("pywebviewFullPath")]
            if paths:
                loop.call_soon_threadsafe(backend.emit, {"ev": "dropped", "paths": paths})

        try:
            window.dom.document.events.dragover += DOMEventHandler(lambda e: None, True, True)
            window.dom.document.events.drop += DOMEventHandler(on_drop, True, True)
        except Exception as e:
            print("drag and drop unavailable:", e)

    window.events.loaded += on_loaded

    def on_closed():
        loop.call_soon_threadsafe(main_task["t"].cancel)

    window.events.closed += on_closed
    webview.start(private_mode=False, storage_path=os.path.join(a.data_dir, "webview"))
    th.join(8)


if __name__ == "__main__":
    main()
