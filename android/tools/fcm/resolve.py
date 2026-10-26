"""Resolves Firebase Android libraries and their transitive deps into ./libs (AAR/JAR).

Examples:
  python resolve.py 23.4.1
  python resolve.py firebase-messaging:23.4.1 firebase-auth:25.0.0 --clean
"""
import os, re, sys, urllib.request, xml.etree.ElementTree as ET
REPOS = ["https://dl.google.com/android/maven2", "https://repo.maven.apache.org/maven2"]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "libs")
os.makedirs(OUT, exist_ok=True)
if "--help" in sys.argv or "-h" in sys.argv:
    print(__doc__.strip())
    raise SystemExit(0)
def get(path):
    for r in REPOS:
        try:
            with urllib.request.urlopen(f"{r}/{path}", timeout=60) as f: return f.read(), r
        except Exception: pass
    return None, None
def ns(t): return re.sub(r"^\{.*?\}", "", t)
def pom(g, a, v):
    data, repo = get(f"{g.replace('.','/')}/{a}/{v}/{a}-{v}.pom")
    return (ET.fromstring(data), repo) if data else (None, None)
def props_of(root):
    p = {}
    for e in root:
        if ns(e.tag) == "properties":
            for c in e: p[ns(c.tag)] = (c.text or "").strip()
    for k in ("groupId", "version"):
        for e in root:
            if ns(e.tag) == k: p["project." + k] = e.text.strip()
    return p
def sub(s, p):
    for _ in range(5): s = re.sub(r"\$\{(.+?)\}", lambda m: p.get(m.group(1), m.group(0)), s)
    return s
def deps(g, a, v):
    root, repo = pom(g, a, v)
    if root is None: return None, None
    props = props_of(root); mgmt = {}
    par = [e for e in root if ns(e.tag) == "parent"]
    if par:
        pg, pa, pv = [next(x.text for x in par[0] if ns(x.tag) == k) for k in ("groupId", "artifactId", "version")]
        proot, _ = pom(pg, pa, pv)
        if proot is not None:
            props = {**props_of(proot), **props}; props.setdefault("project.version", v)
    props.setdefault("project.version", v)
    out = []
    for e in root:
        if ns(e.tag) != "dependencies": continue
        for d in e:
            f = {ns(x.tag): (x.text or "").strip() for x in d}
            if f.get("scope", "compile") not in ("compile", "runtime") or f.get("optional") == "true": continue
            ver = sub(f.get("version", ""), props)
            ver = re.sub(r"[\[\]\(\)]", "", ver).split(",")[0]
            out.append((sub(f["groupId"], props), f["artifactId"], ver))
    return out, repo
def vkey(v): return [int(x) if x.isdigit() else 0 for x in re.split(r"[.\-]", re.sub(r"-.*", "", v))]
want = {}
def visit(g, a, v):
    k = (g, a)
    if k in want and vkey(want[k]) >= vkey(v): return
    want[k] = v
    ds, _ = deps(g, a, v)
    if ds is None: print("no pom", g, a, v, file=sys.stderr); return
    for dg, da, dv in ds:
        if dv: visit(dg, da, dv)
        else: print("noversion", dg, da, "from", a, file=sys.stderr)
args = [a for a in sys.argv[1:] if a != "--clean"]
if not args:
    raise SystemExit("usage: resolve.py <messaging-version> | <artifact:version> [...]")
roots = [("firebase-messaging", args[0])] if ":" not in args[0] else [tuple(a.split(":", 1)) for a in args]
if "--clean" in sys.argv:
    for name in os.listdir(OUT):
        path = os.path.join(OUT, name)
        if os.path.isfile(path): os.remove(path)
for artifact, version in roots:
    visit("com.google.firebase", artifact, version)
# re-walk with final versions so a higher version's own deps are included
for _ in range(2):
    for (g, a), v in list(want.items()): visit(g, a, v)
for (g, a), v in sorted(want.items(), key=lambda item: (0 if item[0][0].startswith("com.google.firebase") else 1, item[0])):
    for ext in ("aar", "jar"):
        data, _ = get(f"{g.replace('.','/')}/{a}/{v}/{a}-{v}.{ext}")
        if data:
            open(os.path.join(OUT, f"{g}_{a}-{v}.{ext}"), "wb").write(data); print(ext, g, a, v, len(data)); break
    else: print("NO ARTIFACT", g, a, v)
