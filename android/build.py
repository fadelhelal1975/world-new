"""Builds sawa.apk without Gradle: aapt2 -> javac -> d8 -> zipalign -> apksigner.
Usage: python build.py            (debug-signed APK in android/out/sawa.apk)
The web UI files shared with the desktop app are copied from app/ui first."""
import glob
import os
import re
import shutil
import subprocess
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fcm_libs

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TOOLS = os.path.join(HERE, "tools")
SDK = os.path.join(TOOLS, "sdk")
JDK = next(os.path.join(TOOLS, d) for d in os.listdir(TOOLS) if d.startswith("jdk-17"))
BT = os.path.join(SDK, "build-tools", "34.0.0")
ANDROID_JAR = os.path.join(SDK, "platforms", "android-34", "android.jar")
SRC = os.path.join(HERE, "src")
BUILD = os.path.join(HERE, "build")
OUT = os.path.join(HERE, "out")
KEYSTORE = os.path.join(HERE, "persistlink.keystore")
VERSION_CODE, VERSION_NAME = 12, "2.1.7"

NOFCM = "--nofcm" in sys.argv   # Firebase-free build: same app and package, no push -> out/sawa-nofcm.apk

env = dict(os.environ, JAVA_HOME=JDK, PATH=os.path.join(JDK, "bin") + os.pathsep + os.environ["PATH"])


def run(*cmd, **kw):
    r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, env=env, **kw)
    if r.returncode:
        print("FAILED:", " ".join(str(c) for c in cmd[:3]), "\n", r.stdout[-2000:], r.stderr[-3000:])
        sys.exit(1)
    return r.stdout


def main():
    shutil.rmtree(BUILD, ignore_errors=True)
    os.makedirs(BUILD)
    os.makedirs(OUT, exist_ok=True)

    # 1) shared web files from the desktop app
    www = os.path.join(SRC, "assets", "www")
    for f in ("sig.js", "rtc.js", "ft.js", "hub.js", "secure.js", "preflight.js", "quality.js", "chat.js", "e2e.js", "msg.js", "chat-bg-dark.jpg", "chat-bg-light.jpg", "theme.js"):
        shutil.copy(os.path.join(ROOT, "app", "ui", f), os.path.join(www, f))

    # 1b) ship minified web code (assets copy under BUILD; the source tree stays readable)
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from minify import minify_tree
    assets_min = os.path.join(BUILD, "assets_min")
    minify_tree(os.path.join(SRC, "assets"), assets_min)
    # One build knob for deployments: PL_HUB_URL=https://hub.example.com python android/build.py
    hub = os.environ.get("PL_HUB_URL", "").strip().rstrip("/")
    if hub:
        with open(os.path.join(assets_min, "www", "config.js"), "w", encoding="utf-8") as f:
            f.write(f'window.PL_CONFIG = {{ hub: "{hub}", brand: "sawa", version: "{VERSION_NAME}" }};\n')

    # 2) resources + manifest -> base.apk and R.java
    gs = os.path.join(ROOT, "firebase", "google-services.json")
    libs_dir = os.path.join(TOOLS, "fcm", "libs")
    manifest = os.path.join(BUILD, "AndroidManifest.xml")
    fb_res = os.path.join(BUILD, "fbres")
    if NOFCM:
        lib_jars, lib_res, lib_pkgs, lib_mans = [], [], [], []
        os.makedirs(fb_res)
        txt = open(os.path.join(SRC, "AndroidManifest.xml"), encoding="utf-8").read()
        txt = re.sub(r'\s*<service\s+android:name="\.PushService".*?</service>', "", txt, flags=re.S)
        open(manifest, "w", encoding="utf-8").write(txt)
    else:
        if not os.path.exists(gs) or not os.path.isdir(libs_dir):
            sys.exit("push needs firebase/google-services.json and android/tools/fcm/libs (python android/tools/fcm/resolve.py 23.4.1); or build with --nofcm")
        lib_jars, lib_res, lib_pkgs, lib_mans = fcm_libs.unpack(libs_dir, os.path.join(BUILD, "libs"))
        fcm_libs.google_values(gs, fb_res, "com.sawacode.app")
        fcm_libs.merge_manifest(os.path.join(SRC, "AndroidManifest.xml"), lib_mans, manifest, "com.sawacode.app")
    compiled = []
    for i, d in enumerate([os.path.join(SRC, "res"), fb_res] + lib_res):
        out = os.path.join(BUILD, f"res{i}.zip")
        run(os.path.join(BT, "aapt2.exe"), "compile", "--dir", d, "-o", out)
        compiled.append(out)
    gen = os.path.join(BUILD, "gen")
    os.makedirs(gen)
    base = os.path.join(BUILD, "base.apk")
    run(os.path.join(BT, "aapt2.exe"), "link", "-o", base, "-I", ANDROID_JAR, "--manifest", manifest,
        *[x for c in compiled for x in ("-R", c)], *(["--extra-packages", ":".join(lib_pkgs)] if lib_pkgs else []), "-A", assets_min, "--java", gen, "--min-sdk-version", "29", "--target-sdk-version", "34",
        "--version-code", str(VERSION_CODE), "--version-name", VERSION_NAME, "--auto-add-overlay")

    # 3) java -> class files
    classes = os.path.join(BUILD, "classes")
    os.makedirs(classes)
    java_files = [f for f in glob.glob(os.path.join(SRC, "java", "**", "*.java"), recursive=True) if not (NOFCM and f.endswith("PushService.java"))]
    if NOFCM:
        java_files += glob.glob(os.path.join(SRC, "java-nofcm", "**", "*.java"), recursive=True)
    java_files = java_files + glob.glob(os.path.join(gen, "**", "*.java"), recursive=True)
    run(os.path.join(JDK, "bin", "javac.exe"), "-source", "8", "-target", "8", "-encoding", "UTF-8", "-Xlint:-options", "-bootclasspath", ANDROID_JAR, "-classpath", os.pathsep.join(lib_jars), "-d", classes, *java_files)

    # 4) class files -> classes.dex
    dex = os.path.join(BUILD, "dex")
    os.makedirs(dex)
    class_files = glob.glob(os.path.join(classes, "**", "*.class"), recursive=True)
    app_jar = os.path.join(BUILD, "app.jar")      # one jar instead of hundreds of paths keeps the command line short
    with zipfile.ZipFile(app_jar, "w") as z:
        for cf in class_files:
            z.write(cf, os.path.relpath(cf, classes))
    class_files = [app_jar]
    d8_args = os.path.join(BUILD, "d8.args")
    with open(d8_args, "w", encoding="utf-8", newline="\n") as f:
        f.write("--release\n--min-api\n29\n--lib\n" + ANDROID_JAR + "\n--output\n" + dex + "\n")
        f.write("\n".join(class_files + lib_jars) + "\n")
    run(os.path.join(BT, "d8.bat"), "@" + d8_args)

    # 5) add classes.dex to the apk, align, sign
    with zipfile.ZipFile(base, "a") as z:
        for d in sorted(glob.glob(os.path.join(dex, "classes*.dex"))):   # multidex: d8 splits past 64k methods
            z.write(d, os.path.basename(d))
    aligned = os.path.join(BUILD, "aligned.apk")
    run(os.path.join(BT, "zipalign.exe"), "-f", "-p", "4", base, aligned)
    if not os.path.exists(KEYSTORE):
        run(os.path.join(JDK, "bin", "keytool.exe"), "-genkeypair", "-keystore", KEYSTORE, "-storepass", "persistlink", "-keypass", "persistlink",
            "-alias", "persistlink", "-keyalg", "RSA", "-keysize", "2048", "-validity", "9125", "-dname", "CN=sawa")
    final = os.path.join(OUT, "sawa-nofcm.apk" if NOFCM else "sawa.apk")
    run(os.path.join(BT, "apksigner.bat"), "sign", "--ks", KEYSTORE, "--ks-pass", "pass:persistlink", "--key-pass", "pass:persistlink",
        "--min-sdk-version", "29", "--out", final, aligned)
    run(os.path.join(BT, "apksigner.bat"), "verify", final)
    print(f"built {final} ({os.path.getsize(final) / 1e6:.2f} MB)")
    cert = run(os.path.join(JDK, "bin", "keytool.exe"), "-list", "-v", "-keystore", KEYSTORE, "-storepass", "persistlink", "-alias", "persistlink")
    fingerprints = [line.strip() for line in cert.splitlines() if line.strip().startswith(("SHA1:", "SHA256:"))]
    if fingerprints:
        print("Firebase Android certificate fingerprints:")
        print("\n".join(fingerprints))


main()
