"""One command for every check: hub, client modules, UI wiring and the two jsdom journeys.
   python tools/run_all_tests.py            (add --no-dom to skip the browser-less journeys)
The jsdom tests need "npm install" once (jsdom is a devDependency)."""
import argparse
import os
import shutil
import socket
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = os.path.join(ROOT, ".tmp")
PY = sys.executable


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def run(name, cmd, env=None, timeout=180):
    print("\n== " + name + " ==", flush=True)
    r = subprocess.run(cmd, cwd=ROOT, env=env, timeout=timeout)
    if r.returncode:
        raise SystemExit(f"{name} failed ({r.returncode})")
    return True


def wait_port(port, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        try:
            s = socket.create_connection(("127.0.0.1", port), 0.5)
            s.close()
            return True
        except OSError:
            time.sleep(0.15)
    raise RuntimeError(f"port {port} did not open")


def wait_file(path, timeout=25):
    end = time.time() + timeout
    while time.time() < end:
        if os.path.exists(path):
            txt = open(path, encoding="utf-8").read().strip()
            if txt:
                return txt
        time.sleep(0.1)
    raise RuntimeError("timed out waiting for " + path)


def stop(p):
    if not p or p.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
        else:
            p.terminate()
    except Exception:
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-dom", action="store_true")
    a = ap.parse_args()
    os.makedirs(TMP, exist_ok=True)
    env = dict(os.environ, TMP=os.path.join(TMP, "os"), TEMP=os.path.join(TMP, "os"), PL_TEST_DB_DIR=os.path.join(TMP, "os"))
    os.makedirs(env["TMP"], exist_ok=True)

    run("hub tests", [PY, "hub/test_hub.py"], env)
    run("client modules", ["node", "tools/test_client.js"], env)
    for t in ("test_quality", "test_preflight", "test_chat", "test_msg", "test_theme"):
        run("unit: " + t, ["node", f"app/tests/{t}.js"], env)
    run("desktop UI wiring", ["node", "tools/ui_check.js"], env)
    run("mobile UI wiring", ["node", "tools/ui_check.js", "android/src/assets/www/index.html", "android/src/assets/www/m.js"], env)
    if a.no_dom:
        print("\nAll static checks passed.")
        return
    has_jsdom = subprocess.run(["node", "-e", "require('jsdom')"], cwd=ROOT, capture_output=True).returncode == 0
    if not has_jsdom:
        print("\njsdom is not installed: skipping the two DOM journeys (run npm install once).")
        print("All static checks passed.")
        return

    hub_port, ui_port, web_port = free_port(), free_port(), free_port()
    procs = []
    try:
        shutil.rmtree(os.path.join(TMP, "dom"), ignore_errors=True)
        os.makedirs(os.path.join(TMP, "dom"), exist_ok=True)
        hub = subprocess.Popen([PY, "hub/hub.py", "--host", "127.0.0.1", "--port", str(hub_port), "--db", os.path.join(TMP, "dom", "hub.db")],
                               cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        procs.append(hub)
        url_file = os.path.join(TMP, "dom", "ui-url.txt")
        benv = dict(env, PL_UI_DATA=os.path.join(TMP, "dom", "profile"), PL_UI_PORT=str(ui_port), PL_UI_URL_FILE=url_file)
        backend = subprocess.Popen([PY, "app/tests/serve_ui.py"], cwd=ROOT, env=benv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        procs.append(backend)
        stat = subprocess.Popen([PY, "tools/serve_static.py", "android/src/assets/www", "--port", str(web_port)],
                                cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        procs.append(stat)
        wait_port(hub_port)
        wait_port(web_port)
        ui_url = wait_file(url_file, 25)
        hub_url = f"http://127.0.0.1:{hub_port}"
        run("desktop journey (jsdom)", ["node", "tools/ui_dom_test.js", ui_url, hub_url], env, 180)
        run("mobile journey (jsdom)", ["node", "tools/mobile_dom_test.js", f"http://127.0.0.1:{web_port}/index.html", hub_url], env, 180)
    finally:
        for p in reversed(procs):
            stop(p)
    print("\nAll tests passed.")


if __name__ == "__main__":
    main()
