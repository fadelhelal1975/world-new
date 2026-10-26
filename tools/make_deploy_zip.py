"""Bundle exactly what a server needs (no app UI, no tests, no secrets)."""
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = [
    "app/signal_server.py",
    "hub/hub.py",
    "hub/admin.py",
    "hub/README.md",
    "hub/deploy/Dockerfile",
    "hub/deploy/docker-compose.yml",
    "hub/deploy/Caddyfile",
    "hub/deploy/setup.sh",
    "hub/deploy/.env.example",
    "hub/deploy/coturn.conf.example",
]
OUT = os.path.join(ROOT, "hub", "persistlink-hub-deploy.zip")

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
    for f in FILES:
        z.write(os.path.join(ROOT, f), f)
print(OUT, os.path.getsize(OUT))
