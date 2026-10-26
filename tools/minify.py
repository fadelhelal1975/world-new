"""Release step: copy a web folder and minify every .js in it with esbuild (comments dropped, local names shortened).
Top-level names stay (the scripts share globals like PLHub/RtcLink), so behaviour is unchanged. This makes the shipped code
harder to read; it is not a security boundary (any app's client code can be taken apart). Security rests on end-to-end
encryption and on the server code staying on the host, never on hiding the client."""
import os
import shutil
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ESBUILD = os.path.join(ROOT, "server", "node_modules", "@esbuild", "win32-x64", "esbuild.exe")
SKIP = {"jsQR.js"}   # already minified third-party code


def minify_tree(src, dst):
    # Antivirus/OneDrive can hold a file in the previous output; a failed rmtree must not break the build.
    shutil.rmtree(dst, ignore_errors=True)
    shutil.copytree(src, dst, dirs_exist_ok=True)
    if not os.path.exists(ESBUILD):
        print("esbuild not found: shipping unminified code")
        return False
    for dp, _, files in os.walk(dst):
        for f in files:
            if f.endswith(".js") and f not in SKIP:
                p = os.path.join(dp, f)
                subprocess.run([ESBUILD, p, "--minify", "--legal-comments=none", "--target=es2019", "--allow-overwrite", f"--outfile={p}", "--log-level=error"], check=True)
    return True
