"""Copy the reviewed tree over an existing checkout without touching builds, secrets or local config.
Run from anywhere: python tools/apply_to_project.py --dest "C:\\Users\\DELL\\Desktop\\persistlink"
Only files whose current content matches one of our published revisions are replaced; anything the user
edited locally is reported and left alone."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import zipfile
from datetime import datetime

SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE_COMMIT = "29f86b5"
ALLOWED_COMMITS = ["29f86b5", "a5b98ba"]
SKIP = {
    "android/src/assets/www/jsQR.js",   # a working copy already ships in the target
    "app/icon.ico",                     # keep the user's custom icon
    "android/tools/README.md",          # target has real build tools, not the placeholder note
}


def sha_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha(path):
    with open(path, "rb") as f:
        return sha_bytes(f.read())


def from_commit(rel, commit):
    try:
        return sha_bytes(subprocess.check_output(["git", "-C", SRC, "show", f"{commit}:{rel}"]))
    except subprocess.CalledProcessError:
        return None


def changed():
    out = subprocess.check_output(["git", "-C", SRC, "diff", "--name-only", f"{BASE_COMMIT}..HEAD"], text=True)
    return [line.strip() for line in out.splitlines() if line.strip()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", required=True)
    ap.add_argument("--no-backup", action="store_true")
    a = ap.parse_args()
    dest = os.path.abspath(a.dest)
    if not os.path.isdir(dest):
        raise SystemExit("not a folder: " + dest)
    files = [f for f in changed() if f not in SKIP and not f.startswith(".git")]
    safe, blocked = [], []
    for rel in files:
        target = os.path.join(dest, rel)
        if not os.path.exists(target):
            safe.append(rel)
            continue
        current = sha(target)
        if any(from_commit(rel, c) == current for c in ALLOWED_COMMITS):
            safe.append(rel)
        else:
            blocked.append(rel)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = os.path.join(os.path.dirname(dest), f"persistlink_before_2.1_{stamp}.zip")
    if not a.no_backup:
        roots = ["app/ui", "app/backend.py", "app/tests", "hub/hub.py", "hub/admin.py", "hub/deploy", "hub/test_hub.py",
                 "android/src", "android/build.py", "tools", "PersistLink.spec", "README.md", "UPGRADE_2.0.md", "UPGRADE_2.1.md"]
        with zipfile.ZipFile(backup, "w", zipfile.ZIP_DEFLATED) as z:
            for root in roots:
                full = os.path.join(dest, root)
                if os.path.isfile(full):
                    z.write(full, root)
                elif os.path.isdir(full):
                    for dp, _, fs in os.walk(full):
                        if "\\build" in dp or "\\out" in dp:
                            continue
                        for f in fs:
                            if f.endswith((".exe", ".apk")):
                                continue
                            p = os.path.join(dp, f)
                            z.write(p, os.path.relpath(p, dest))
    for rel in safe:
        target = os.path.join(dest, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copy2(os.path.join(SRC, rel), target)
    manifest = {
        "applied_at": stamp, "source": SRC, "files": safe, "skipped_local_changes": blocked,
        "backup": None if a.no_backup else backup,
    }
    with open(os.path.join(dest, "APPLIED_2.1.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(json.dumps({"applied": len(safe), "blocked": blocked, "backup": manifest["backup"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
