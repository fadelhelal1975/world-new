"""Serves sawa.apk over an https link (cloudflared quick tunnel) and shows a QR code to download it on the phone.
Run:  python send-apk.py        (stops by itself after 15 minutes; Ctrl+C stops it earlier)

Why https: Chrome on Android blocks downloading an installer from a plain http:// link. The tunnel also means the
phone does not have to be on the same Wi-Fi. The link is random and the file is only the public APK (no secrets).
Android then asks to allow installing from this source (Settings > Install unknown apps) and installs it."""
import atexit
import http.server
import os
import re
import subprocess
import sys
import threading
import time

import qrcode

HERE = os.path.dirname(os.path.abspath(__file__))
APK = os.path.join(HERE, "out", "sawa.apk")
CLOUDFLARED = os.path.join(os.path.dirname(HERE), "app", "bin", "cloudflared.exe")
PORT = 8300
LIFETIME = 15 * 60


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] not in ("/", "/sawa.apk"):
            self.send_error(404)
            return
        data = open(APK, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.android.package-archive")
        self.send_header("Content-Disposition", 'attachment; filename="sawa.apk"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        print(time.strftime("%H:%M:%S"), "downloaded by", self.headers.get("CF-Connecting-IP") or self.client_address[0], flush=True)

    def log_message(self, *a):
        pass


def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H)  # loopback only: the tunnel is the only way in
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    proc = subprocess.Popen([CLOUDFLARED, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"http://127.0.0.1:{PORT}"],
                            stderr=subprocess.PIPE, stdout=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    atexit.register(lambda: proc.poll() is None and proc.terminate())
    found = {"url": None, "ready": False}

    def reader():
        for line in proc.stderr:
            m = re.search(rb"https://[a-z0-9-]+\.trycloudflare\.com", line)
            if m and not found["url"]:
                found["url"] = m.group(0).decode()
            if found["url"] and b"Registered tunnel connection" in line:
                found["ready"] = True

    threading.Thread(target=reader, daemon=True).start()
    for _ in range(60):
        if found["ready"]:
            break
        time.sleep(1)
    if not found["ready"]:
        print("could not open the tunnel (check the internet connection)")
        proc.terminate()
        sys.exit(1)
    time.sleep(8)  # a brand-new name takes a few seconds to reach the phone's DNS
    url = found["url"] + "/sawa.apk"
    img = os.path.join(HERE, "out", f"download-qr-{int(time.time())}.png")  # a viewer may still hold the previous one open
    qrcode.make(url, box_size=10, border=4).save(img)
    print("Open on the phone:", url, flush=True)
    print("QR image:", img, "(opening it now)", flush=True)
    try:
        os.startfile(img)
    except OSError:
        pass
    try:
        time.sleep(LIFETIME)
    except KeyboardInterrupt:
        pass
    proc.terminate()
    srv.shutdown()
    print("stopped")


main()
