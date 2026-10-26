"""Firebase Messaging without Gradle: unpacks the AARs in tools/fcm/libs (python tools/fcm/resolve.py 23.4.1 downloads them),
merges their manifests into ours and writes the google-services values (from firebase/google-services.json) as a resource."""
import glob
import json
import os
import re
import xml.etree.ElementTree as ET
import zipfile

A = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", A)
N = "{%s}name" % A


def unpack(libs_dir, dest):
    """-> (classes jars, res dirs, extra R packages, manifests)"""
    jars, res, pkgs, mans = [], [], [], []
    files = sorted(glob.glob(os.path.join(libs_dir, "*")))
    names = {os.path.basename(f) for f in files}
    for f in files:
        name = os.path.basename(f)
        android_name = os.path.splitext(name.replace("-jvm-", "-android-"))[0]
        if "-jvm-" in name and any(os.path.splitext(candidate)[0] == android_name for candidate in names):
            continue
        if f.endswith(".jar"):
            jars.append(f)
            continue
        d = os.path.join(dest, os.path.basename(f)[:-4])
        with zipfile.ZipFile(f) as z:
            z.extractall(d)
        if os.path.exists(os.path.join(d, "classes.jar")):
            jars.append(os.path.join(d, "classes.jar"))
        if os.path.isdir(os.path.join(d, "res")) and os.listdir(os.path.join(d, "res")):
            res.append(os.path.join(d, "res"))
        m = open(os.path.join(d, "AndroidManifest.xml"), encoding="utf-8").read()
        pkgs.append(re.search(r'package="([^"]+)"', m).group(1))
        mans.append(m)
    return jars, res, pkgs, mans


def merge_manifest(own_path, lib_manifests, out_path, app_id):
    own = ET.parse(own_path).getroot()
    app = own.find("application")
    have = {(e.tag, e.get(N)) for e in list(own) + list(app)}
    for text in lib_manifests:
        text = text.replace("${applicationId}", app_id)
        root = ET.fromstring(text)
        pkg = root.get("package")
        for e in root:
            if e.tag in ("uses-permission", "permission", "queries", "uses-feature") and (e.tag, e.get(N)) not in have:
                own.insert(0, e); have.add((e.tag, e.get(N)))
        lapp = root.find("application")
        if lapp is None:
            continue
        for e in lapp:
            name = e.get(N)
            if name and name.startswith("."):
                e.set(N, pkg + name)
            key = (e.tag, e.get(N))
            if key in have:
                if e.get(N) and e.get(N).endswith("ComponentDiscoveryService"):   # one discovery service, metadata of every library
                    tgt = next(x for x in app if x.get(N) == e.get(N))
                    names = {x.get(N) for x in tgt}
                    for md in e:
                        if md.get(N) not in names:
                            tgt.append(md)
                continue
            app.append(e); have.add(key)
    ET.ElementTree(own).write(out_path, encoding="utf-8", xml_declaration=True)


def google_values(json_path, out_dir, package):
    """Same string resources the google-services Gradle plugin generates."""
    j = json.load(open(json_path, encoding="utf-8"))
    cli = next(c for c in j["client"] if c["client_info"]["android_client_info"]["package_name"] == package)
    vals = {
        "google_app_id": cli["client_info"]["mobilesdk_app_id"],
        "gcm_defaultSenderId": j["project_info"]["project_number"],
        "google_api_key": cli["api_key"][0]["current_key"],
        "google_crash_reporting_api_key": cli["api_key"][0]["current_key"],
        "project_id": j["project_info"]["project_id"],
        "google_storage_bucket": j["project_info"].get("storage_bucket", ""),
        "firebase_database_url": j["project_info"].get("firebase_url", ""),
    }
    os.makedirs(os.path.join(out_dir, "values"), exist_ok=True)
    with open(os.path.join(out_dir, "values", "firebase.xml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n')
        for k, v in vals.items():
            if v:
                f.write(f'    <string name="{k}" translatable="false">{v}</string>\n')
        f.write("</resources>\n")
