"""Operator tool: create an account with a chosen number and review abuse reports.
   python admin.py --db hub.db create 111222333 "اسم"
   python admin.py --db hub.db reports
Prints the account restore code (PLA1...). Whoever holds the code owns the number, so keep it private."""
import argparse
import base64
import json
import secrets
import sys
import time

sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from hub import Store, now  # noqa: E402


def code(hub, uid, token, name):
    raw = json.dumps({"h": hub, "i": uid, "t": token, "n": name}, ensure_ascii=False).encode()
    return "PLA1." + base64.urlsafe_b64encode(raw).decode().rstrip("=")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--hub", default="")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create"); c.add_argument("id"); c.add_argument("name")
    r = sub.add_parser("reports"); r.add_argument("--limit", type=int, default=50)
    a = ap.parse_args()
    st = Store(a.db)
    if a.cmd == "reports":
        rows = st.reports(a.limit)
        if not rows:
            print("no reports")
        for reporter, target, reason, ts, handled in rows:
            print(f"{time.strftime('%Y-%m-%d %H:%M', time.localtime(ts))}  {reporter} -> {target}  [{reason[:160]}]")
        sys.exit(0)
    uid = a.id.replace("-", "")
    if not (uid.isdigit() and len(uid) == 9 and uid[0] != "0"):
        sys.exit("the number must be 9 digits and not start with 0")
    if st.name(uid) is not None:
        sys.exit("that number is taken")
    token = secrets.token_urlsafe(24)
    st.db.execute("insert into accounts(id,name,token_hash,created) values(?,?,?,?)", (uid, a.name, st._h(token), now())); st.db.commit()
    print(code(a.hub, uid, token, a.name))
