"""Point a fresh checkout at a Hub without editing code.
   python tools/configure.py --hub https://hub.example.com
Writes app/config.json (desktop) and android/src/assets/www/config.js (phone)."""
import argparse
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hub", required=True)
    ap.add_argument("--brand", default="PersistLink")
    ap.add_argument("--version", default="2.1.2")
    a = ap.parse_args()
    hub = a.hub.strip().rstrip("/")
    if not (hub.startswith("https://") or hub.startswith("http://127.0.0.1") or hub.startswith("http://localhost")):
        raise SystemExit("use https:// (plain http is only accepted for localhost)")
    cfg = {"hub": hub, "brand": a.brand, "version": a.version}
    with open(os.path.join(ROOT, "app", "config.json"), "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    with open(os.path.join(ROOT, "android", "src", "assets", "www", "config.js"), "w", encoding="utf-8") as f:
        f.write("window.PL_CONFIG = " + json.dumps(cfg, ensure_ascii=False) + ";\n")
    print("configured:", hub)


if __name__ == "__main__":
    main()
