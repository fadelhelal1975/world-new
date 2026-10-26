"""Tiny threaded static server for inspecting the phone UI in a browser/jsdom (development only)."""
import argparse
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--port", type=int, default=50594)
    ap.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    os.chdir(os.path.abspath(a.dir))
    srv = ThreadingHTTPServer((a.host, a.port), SimpleHTTPRequestHandler)
    print(f"serving {os.getcwd()} on http://{a.host}:{a.port}", flush=True)
    srv.serve_forever()
