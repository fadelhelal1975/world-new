# PyInstaller spec: onedir, windowed. Build: python -m PyInstaller sawa.spec --noconfirm
from PyInstaller.utils.hooks import collect_submodules, collect_data_files
import os
import sys

sys.path.insert(0, os.path.abspath("tools"))
from minify import minify_tree

minify_tree("app/ui", "build_ui_min")
datas = [("build_ui_min", "ui")] + collect_data_files("webview")
# Optional: shipped tunnel binary and icon. A build without them still runs (LAN calls and remote support work).
if os.path.exists("app/bin/cloudflared.exe"):
    datas.append(("app/bin/cloudflared.exe", "bin"))
if os.path.exists("app/config.json"):
    datas.append(("app/config.json", "."))
icon = "app/icon.ico" if os.path.exists("app/icon.ico") else None

hidden = collect_submodules("webview") + ["qrcode.image.svg", "mss", "aiohttp"]
a = Analysis(["app/main.py"], pathex=["app"], datas=datas, hiddenimports=hidden,
             excludes=["tkinter", "pytest", "PyInstaller", "numpy.tests"], noarchive=False)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="sawa", console=False, icon=icon)
coll = COLLECT(exe, a.binaries, a.datas, name="sawa")
