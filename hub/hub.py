"""sawa Hub: accounts (a generated number), presence, ringing and per-call signaling sessions.

One process serves
  GET  /health
  POST /api/register   {name}              -> {id, token}      (rate limited per IP)
  WS   /presence       account websocket: hello, call, accept, reject, cancel, end, lookup, block, unblock, name, push,
                       pubkey, getkey, msg, ack (offline text messages, see below)
  WS   /ws             the resumable signaling relay (signal_server.py); a call is one session created by the hub.

A call: caller sends {t:"call", to}. The hub creates a session (id + secret known only to the two parties), rings the callee
with {t:"incoming", call, from, name, session, secret}, and tells the caller {t:"calling", call, session, secret}.
After {t:"accept"} both connect to /ws with that session (caller as "host", callee as "controller") and run WebRTC as usual.

Messages: the hub is a mailbox for END-TO-END ENCRYPTED text. The apps encrypt on the device (ECDH P-256 + AES-GCM); the hub only sees
{from, to, id, opaque ciphertext, time}. {t:"msg", to, mid, ct} is stored until the recipient sends {t:"ack", mids}; it is then deleted
(and the sender is told "delivered"). Undelivered messages are dropped after 14 days. Public keys are stored so contacts can find each other's.

Run:  python hub.py --port 8080 --db hub.db        (env: PL_HUB_DB, PORT, PL_TRUST_PROXY=1 behind a proxy/CDN)
"""
import argparse
import asyncio
import base64
import hashlib
import hmac
import re
import json
import os
import secrets
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict, deque

from aiohttp import WSMsgType, web

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from signal_server import SignalServer  # noqa: E402

MSG_CT_MAX = 12000           # base64url characters of one encrypted message (2000 chars of text fit with room to spare)
MSG_TTL = 14 * 86400
MSG_PER_RECIPIENT = 500
MSG_PER_PAIR = 200
KEY_MAX = 200
RING_SECONDS = 40
CALL_MAX_AGE = 12 * 3600
NAME_MAX = 40
PHONE_RE = re.compile(r"^\+[1-9]\d{7,14}$")
ALLOWED_ORIGIN = re.compile(os.environ.get("PL_ALLOWED_ORIGINS") or r"^(https://app\.persistlink\.local|http://127\.0\.0\.1(:\d+)?)$")


def now():
    return time.time()


class Limiter:
    """Sliding window: allow(key, n, seconds)."""

    def __init__(self):
        self.hits = defaultdict(deque)

    def allow(self, key, n, seconds):
        q = self.hits[key]
        t = now()
        while q and q[0] < t - seconds:
            q.popleft()
        if len(q) >= n:
            return False
        q.append(t)
        return True

    def sweep(self):
        for k in [k for k, q in self.hits.items() if not q or q[-1] < now() - 3600]:
            del self.hits[k]


class Store:
    def __init__(self, path):
        self.missed = {}
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
            create table if not exists accounts(id text primary key, name text, token_hash text, created real, push text);
            create table if not exists blocks(owner text, blocked text, primary key(owner, blocked));
            create table if not exists missed(callee text, caller text, ts real);
            create table if not exists inbox(seq integer primary key autoincrement, to_id text, from_id text, mid text, ct text, ts real, unique(from_id, mid));
            create index if not exists inbox_to on inbox(to_id);
            create table if not exists reports(id integer primary key autoincrement, reporter text, target text, reason text, ts real, handled integer default 0);
        """)
        try:
            self.db.execute("alter table accounts add column pubkey text")
        except sqlite3.OperationalError:
            pass   # column already there
        for column in ("phone_hash text", "phone_last4 text"):
            try:
                self.db.execute("alter table accounts add column " + column)
            except sqlite3.OperationalError:
                pass
        self.db.execute("create unique index if not exists accounts_phone_hash on accounts(phone_hash) where phone_hash is not null")
        self.db.commit()

    # ---- end-to-end encrypted mailbox: ciphertext only, deleted on delivery ----
    def set_pubkey(self, uid, key):
        self.db.execute("update accounts set pubkey=? where id=?", (key, uid)); self.db.commit()

    def get_pubkey(self, uid):
        r = self.db.execute("select pubkey from accounts where id=?", (uid,)).fetchone()
        return r[0] if r else None

    def inbox_add(self, to, frm, mid, ct):
        """-> "ok" | "full". Idempotent per (sender, mid)."""
        if self.db.execute("select 1 from inbox where from_id=? and mid=?", (frm, mid)).fetchone():
            return "ok"
        if self.db.execute("select count(*) from inbox where to_id=?", (to,)).fetchone()[0] >= MSG_PER_RECIPIENT:
            return "full"
        if self.db.execute("select count(*) from inbox where to_id=? and from_id=?", (to, frm)).fetchone()[0] >= MSG_PER_PAIR:
            return "full"
        self.db.execute("insert into inbox(to_id,from_id,mid,ct,ts) values(?,?,?,?,?)", (to, frm, mid, ct, now()))
        self.db.commit()
        return "ok"

    def inbox_list(self, to, limit=300):
        return self.db.execute("select from_id, mid, ct, ts from inbox where to_id=? order by seq limit ?", (to, limit)).fetchall()

    def inbox_ack(self, to, mids):
        """Delete delivered messages; -> [(from_id, mid)] that really existed."""
        out = []
        for mid in mids:
            r = self.db.execute("select from_id from inbox where to_id=? and mid=?", (to, mid)).fetchone()
            if r:
                out.append((r[0], mid))
                self.db.execute("delete from inbox where to_id=? and mid=?", (to, mid))
        self.db.commit()
        return out

    def inbox_sweep(self):
        self.db.execute("delete from inbox where ts < ?", (now() - MSG_TTL,)); self.db.commit()

    @staticmethod
    def _h(token):
        return hashlib.sha256(token.encode()).hexdigest()

    def create(self, name):
        for _ in range(50):
            uid = str(secrets.randbelow(900_000_000) + 100_000_000)
            if not self.db.execute("select 1 from accounts where id=?", (uid,)).fetchone():
                token = secrets.token_urlsafe(24)
                self.db.execute("insert into accounts(id,name,token_hash,created) values(?,?,?,?)", (uid, name, self._h(token), now()))
                self.db.commit()
                return uid, token
        raise RuntimeError("no free id")

    def check(self, uid, token):
        r = self.db.execute("select token_hash, name from accounts where id=?", (uid,)).fetchone()
        if r and hmac.compare_digest(r[0], self._h(str(token))):
            return r[1]
        return None

    def name(self, uid):
        r = self.db.execute("select name from accounts where id=?", (uid,)).fetchone()
        return r[0] if r else None

    def set_name(self, uid, name):
        self.db.execute("update accounts set name=? where id=?", (name, uid)); self.db.commit()

    def set_phone(self, uid, phone_hash, last4):
        try:
            self.db.execute("update accounts set phone_hash=?, phone_last4=? where id=?", (phone_hash, last4, uid)); self.db.commit()
            return True
        except sqlite3.IntegrityError:
            return False

    def phone_status(self, uid):
        r = self.db.execute("select phone_last4 from accounts where id=?", (uid,)).fetchone()
        return r[0] if r and r[0] else None

    def get_push(self, uid):
        r = self.db.execute("select push from accounts where id=?", (uid,)).fetchone()
        return r[0] if r else None

    def set_push(self, uid, tok):
        self.db.execute("update accounts set push=? where id=?", (tok, uid)); self.db.commit()

    def blocked(self, owner, who):
        return bool(self.db.execute("select 1 from blocks where owner=? and blocked=?", (owner, who)).fetchone())

    def rotate(self, uid):
        """Issue a new token and invalidate the old one. Used by "sign out other devices" and after a recovery."""
        token = secrets.token_urlsafe(24)
        self.db.execute("update accounts set token_hash=? where id=?", (self._h(token), uid))
        self.db.commit()
        return token

    def add_report(self, reporter, target, reason):
        self.db.execute("insert into reports(reporter,target,reason,ts) values(?,?,?,?)", (reporter, target, reason[:500], now()))
        self.db.commit()

    def reports(self, limit=100):
        return self.db.execute("select reporter,target,reason,ts,handled from reports order by id desc limit ?", (limit,)).fetchall()

    def block(self, owner, who, on):
        if on:
            self.db.execute("insert or ignore into blocks values(?,?)", (owner, who))
        else:
            self.db.execute("delete from blocks where owner=? and blocked=?", (owner, who))
        self.db.commit()

    # Missed calls stay in memory only (never written to disk): a restart forgets them, and a copy of the database shows no who-called-whom.
    def add_missed(self, callee, caller):
        q = self.missed.setdefault(callee, [])
        q.append((caller, now()))
        del q[:-20]

    def take_missed(self, callee):
        rows = [r for r in self.missed.pop(callee, []) if r[1] > now() - 7 * 86400]
        return [{"from": r[0], "name": self.name(r[0]), "ts": r[1]} for r in rows]


class Fcm:
    """Minimal FCM HTTP v1 sender (OAuth2 service-account JWT). Needs PyJWT + cryptography; absent or unset = push disabled."""

    def __init__(self, path):
        self.info = json.load(open(path))
        self.token, self.exp = None, 0

    @classmethod
    def from_env(cls):
        path = os.environ.get("FCM_SERVICE_ACCOUNT")
        if not path or not os.path.exists(path):
            return None
        try:
            import jwt  # noqa: F401
            return cls(path)
        except Exception as e:
            print("push disabled:", e)
            return None

    def _access(self):
        import jwt
        import urllib.parse
        import urllib.request
        if self.token and self.exp > now() + 60:
            return self.token
        t = int(now())
        assertion = jwt.encode({"iss": self.info["client_email"], "scope": "https://www.googleapis.com/auth/firebase.messaging",
                                "aud": "https://oauth2.googleapis.com/token", "iat": t, "exp": t + 3600}, self.info["private_key"], algorithm="RS256")
        body = urllib.parse.urlencode({"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion}).encode()
        r = json.load(urllib.request.urlopen(urllib.request.Request("https://oauth2.googleapis.com/token", data=body), timeout=10))
        self.token, self.exp = r["access_token"], now() + int(r.get("expires_in", 3600))
        return self.token

    def send(self, device_token, data):
        import urllib.request
        msg = {"message": {"token": device_token, "data": {k: str(v) for k, v in data.items()}, "android": {"priority": "HIGH", "ttl": "40s"}}}
        req = urllib.request.Request(f"https://fcm.googleapis.com/v1/projects/{self.info['project_id']}/messages:send",
                                     data=json.dumps(msg).encode(), headers={"Authorization": "Bearer " + self._access(), "Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=10).read()
        return True


class TwilioVerify:
    """Optional SMS verification. Phone numbers never enter the Hub database; only an HMAC and last four digits do."""

    def __init__(self, sid, token, service):
        self.sid, self.token, self.service = sid, token, service

    @classmethod
    def from_env(cls):
        sid, token, service = (os.environ.get("TWILIO_ACCOUNT_SID"), os.environ.get("TWILIO_AUTH_TOKEN"), os.environ.get("TWILIO_VERIFY_SERVICE_SID"))
        return cls(sid, token, service) if sid and token and service else None

    def _post(self, path, data):
        raw = urllib.parse.urlencode(data).encode()
        auth = base64.b64encode((self.sid + ":" + self.token).encode()).decode()
        req = urllib.request.Request("https://verify.twilio.com/v2/Services/" + self.service + path, data=raw,
                                     headers={"Authorization": "Basic " + auth, "Content-Type": "application/x-www-form-urlencoded"})
        try:
            return json.load(urllib.request.urlopen(req, timeout=12))
        except Exception as e:
            raise RuntimeError("sms-unavailable") from e

    def start(self, phone):
        return self._post("/Verifications", {"To": phone, "Channel": "sms"})

    def check(self, phone, code):
        return self._post("/VerificationCheck", {"To": phone, "Code": code}).get("status") == "approved"


class Call:
    def __init__(self, caller, callee, session):
        self.id = secrets.token_urlsafe(9)
        self.caller, self.callee, self.session = caller, callee, session
        self.state = "ringing"
        self.pending = None      # the "incoming" message waiting for a callee that was woken by push
        self.created = now()
        self.timer = None


class Hub:
    def __init__(self, db_path, trust_proxy=False):
        self.store = Store(db_path)
        self.sig = SignalServer(secrets.token_urlsafe(24))   # its own pair secret is never given out: sessions come from new_session()
        self.online = {}      # id -> ws
        self.calls = {}       # call id -> Call
        self.by_user = {}     # id -> Call (ringing or active)
        self.lim = Limiter()
        self.links = {}       # temporary support links: token -> {code, owner, exp}; memory only, one use, 1 hour
        self.trust_proxy = trust_proxy
        self.fcm = Fcm.from_env()
        self.sms = TwilioVerify.from_env()
        self.phone_hash_key = (os.environ.get("PHONE_HASH_SECRET") or os.environ.get("TWILIO_AUTH_TOKEN") or "").encode()
        self.sig.max_msg = 64 * 1024                      # a call relays small signaling messages only
        self.sig.max_log_bytes = 1024 * 1024
        self.sig.allowed_kinds = {"rtc", "rtc-meta", "rtc-kick", "call", "mode", "bye", "bye-controller"}
        self.sig.ip_fn = self.ip
        self.grace_s = 30
        # TURN (coturn REST credentials): set TURN_URLS="turn:host:3478?transport=udp,turns:host:5349" and TURN_SECRET.
        # Without them the apps still get STUN; calls work on most home networks, not behind symmetric NAT / CGNAT.
        self.stun = [u for u in (os.environ.get("STUN_URLS") or "stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478").split(",") if u]
        self.turn_urls = [u for u in (os.environ.get("TURN_URLS") or "").split(",") if u]
        self.turn_secret = os.environ.get("TURN_SECRET") or ""
        try:
            self.turn_ttl = max(300, int(os.environ.get("TURN_TTL") or 3600))
        except ValueError:
            self.turn_ttl = 3600

    # ---- helpers ----------------------------------------------------------------------------
    def ip(self, request):
        if self.trust_proxy:
            return request.headers.get("CF-Connecting-IP") or request.headers.get("X-Forwarded-For", "").split(",")[0].strip() or request.remote or "?"
        return request.remote or "?"

    async def push(self, uid, msg):
        ws = self.online.get(uid)
        if ws is not None and not ws.closed:
            try:
                await ws.send_str(json.dumps(msg))
                return True
            except Exception:
                pass
        return False

    async def notify_offline(self, uid, caller, kind="call"):
        """Wake the callee's phone through Firebase Cloud Messaging (HTTP v1). Active only when FCM_SERVICE_ACCOUNT points to a
        service-account JSON on this server and the account registered a push token. The message carries no secrets: the phone
        wakes, connects to /presence and receives the pending call there."""
        token = self.store.get_push(uid)
        if not token or not self.fcm:
            return False
        try:
            return await asyncio.get_running_loop().run_in_executor(None, self.fcm.send, token, {"type": "wake", "kind": kind})
        except Exception:
            return False

    def finish(self, call, state):
        if call.state not in ("ringing", "active"):
            return
        if call.timer:
            call.timer.cancel()
        call.state = state
        for u in (call.caller, call.callee):
            if self.by_user.get(u) is call:
                del self.by_user[u]
        self.calls.pop(call.id, None)
        asyncio.ensure_future(self.sig.drop_session(call.session))

    async def ring_timeout(self, call):
        await asyncio.sleep(RING_SECONDS)
        if call.state == "ringing":
            self.finish(call, "missed")
            self.store.add_missed(call.callee, call.caller)
            await self.push(call.caller, {"t": "call-state", "call": call.id, "state": "missed"})
            await self.push(call.callee, {"t": "call-state", "call": call.id, "state": "missed"})

    # ---- http -------------------------------------------------------------------------------
    async def register(self, request):
        if not self.lim.allow("reg:" + self.ip(request), 5, 3600):
            return web.json_response({"error": "too many registrations, try later"}, status=429)
        try:
            body = await request.json()
        except Exception:
            body = {}
        name = str(body.get("name") or "").strip()[:NAME_MAX] or "مستخدم"
        uid, token = self.store.create(name)
        return web.json_response({"id": uid, "token": token, "name": name})

    def phone_hash(self, phone):
        return hmac.new(self.phone_hash_key, phone.encode(), hashlib.sha256).hexdigest()

    async def phone_start(self, request):
        if not self.sms or not self.phone_hash_key:
            return web.json_response({"error": "phone verification unavailable"}, status=503)
        try:
            uid, body = await self._account(request)
        except web.HTTPException as e:
            return web.json_response({"error": "bad account"}, status=e.status)
        phone = re.sub(r"[\s()\-]", "", str(body.get("phone") or ""))
        if not PHONE_RE.fullmatch(phone):
            return web.json_response({"error": "invalid phone"}, status=400)
        ip = self.ip(request)
        if not self.lim.allow("phone-start:" + ip, 5, 3600) or not self.lim.allow("phone-start-account:" + uid, 5, 3600):
            return web.json_response({"error": "too many attempts, try later"}, status=429)
        try:
            await asyncio.to_thread(self.sms.start, phone)
        except RuntimeError:
            return web.json_response({"error": "sms unavailable"}, status=503)
        return web.json_response({"ok": True, "last4": phone[-4:]})

    async def phone_verify(self, request):
        if not self.sms or not self.phone_hash_key:
            return web.json_response({"error": "phone verification unavailable"}, status=503)
        try:
            uid, body = await self._account(request)
        except web.HTTPException as e:
            return web.json_response({"error": "bad account"}, status=e.status)
        phone = re.sub(r"[\s()\-]", "", str(body.get("phone") or ""))
        code = str(body.get("code") or "").strip()
        if not PHONE_RE.fullmatch(phone) or not re.fullmatch(r"\d{4,10}", code):
            return web.json_response({"error": "invalid phone or code"}, status=400)
        if not self.lim.allow("phone-verify:" + self.ip(request), 10, 3600) or not self.lim.allow("phone-verify-account:" + uid, 10, 3600):
            return web.json_response({"error": "too many attempts, try later"}, status=429)
        try:
            approved = await asyncio.to_thread(self.sms.check, phone, code)
        except RuntimeError:
            return web.json_response({"error": "sms unavailable"}, status=503)
        if not approved:
            return web.json_response({"error": "invalid code"}, status=400)
        if not self.store.set_phone(uid, self.phone_hash(phone), phone[-4:]):
            return web.json_response({"error": "phone already used"}, status=409)
        return web.json_response({"ok": True, "last4": phone[-4:]})

    async def _account(self, request):
        """Token check shared by the small JSON endpoints (no cookies, no sessions: the bearer token is the account)."""
        try:
            body = await request.json()
        except Exception:
            raise web.HTTPBadRequest(text='{"error":"bad json"}', content_type="application/json")
        uid = str(body.get("id", ""))
        name = self.store.check(uid, body.get("token", ""))
        if name is None:
            raise web.HTTPUnauthorized(text='{"error":"bad account"}', content_type="application/json")
        return uid, body

    async def rotate(self, request):
        ip = self.ip(request)
        if not self.lim.allow("rotate:" + ip, 10, 3600):
            return web.json_response({"error": "too many attempts, try later"}, status=429)
        try:
            uid, _ = await self._account(request)
        except web.HTTPException as e:
            return web.json_response({"error": "bad account"}, status=e.status)
        token = self.store.rotate(uid)
        ws = self.online.get(uid)          # every other device is signed out; this client reconnects with the new token
        if ws is not None and not ws.closed:
            asyncio.ensure_future(ws.close(code=4001, message=b"token rotated"))
        return web.json_response({"id": uid, "token": token})

    async def report(self, request):
        if not self.lim.allow("report:" + self.ip(request), 20, 3600):
            return web.json_response({"error": "too many reports, try later"}, status=429)
        try:
            uid, body = await self._account(request)
        except web.HTTPException as e:
            return web.json_response({"error": "bad account"}, status=e.status)
        target = re.sub(r"\D", "", str(body.get("target", "")))
        if not re.fullmatch(r"\d{9}", target) or target == uid or self.store.name(target) is None:
            return web.json_response({"error": "unknown account"}, status=400)
        self.store.add_report(uid, target, str(body.get("reason") or ""))
        self.store.block(uid, target, True)  # reporting someone also stops them from ringing this account
        return web.json_response({"ok": True, "blocked": target})

    async def invite(self, request):
        """A shareable https link for a person: opens the app with a call deep link (no account data on the page)."""
        n = re.sub(r"\D", "", request.match_info.get("n", ""))
        if len(n) != 9 or self.store.name(n) is None:
            raise web.HTTPNotFound(text="not found")
        scheme = f"sawa://call/{n}"
        page = f"""<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>اتصال عبر sawa</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0b10;color:#f1f3f9;font:16px/1.7 "Segoe UI",Tahoma,sans-serif}}
main{{max-width:360px;padding:32px;text-align:center}}span{{display:inline-grid;place-items:center;width:64px;height:64px;border-radius:20px;background:linear-gradient(135deg,#8d7dff,#21d4a7);color:#0b0d13;font-size:30px}}
h1{{font-size:22px;margin:18px 0 6px}}p{{color:#8b93a9;font-size:13px;margin:0 0 20px}}
a{{display:block;padding:14px;border-radius:14px;background:linear-gradient(135deg,#8d7dff,#6a58f5);color:#fff;text-decoration:none;font-weight:700}}
small{{display:block;color:#646c80;font-size:11px;margin-top:14px}}</style>
<main><span>☎</span><h1>اتصال بـ sawa</h1><p>رقم الطرف: <bdi dir="ltr">{n[:3]}-{n[3:6]}-{n[6:]}</bdi><br>افتح التطبيق لقبول المكالمة.</p>
<a href="{scheme}">افتح sawa</a><small>لا يعمل الزر؟ ثبّت التطبيق ثم أعد فتح الرابط.</small></main>
<script>setTimeout(function(){{location.href="{scheme}";}},600);</script></html>"""
        return web.Response(text=page, content_type="text/html", headers={"Cache-Control": "no-store"})

    # ---- temporary one-time support links: /s/<token> -----------------------------------------
    LINK_TTL = 3600
    LINK_MAX_PER_ACCOUNT = 5

    async def link_create(self, request):
        """The host turns its raw support code into a link that works once and expires in an hour. The code is held in
        memory only and handed out once, by the redeem call: opening the page (a chat preview, for example) uses nothing up."""
        if not self.lim.allow("link:" + self.ip(request), 30, 3600):
            return web.json_response({"error": "too many links, try later"}, status=429)
        try:
            uid, body = await self._account(request)
        except web.HTTPException as e:
            return web.json_response({"error": "bad account"}, status=e.status)
        code = str(body.get("code") or "").strip()
        if not code.startswith("PL1.") or len(code) > 2000:
            return web.json_response({"error": "bad code"}, status=400)
        mine = [t for t, v in self.links.items() if v["owner"] == uid]
        for t in mine[: max(0, len(mine) - self.LINK_MAX_PER_ACCOUNT + 1)]:
            self.links.pop(t, None)                      # oldest links of this account make room
        token = secrets.token_urlsafe(16)
        self.links[token] = {"code": code, "owner": uid, "exp": now() + self.LINK_TTL}
        base = f"{request.headers.get('X-Forwarded-Proto', request.scheme) if self.trust_proxy else request.scheme}://{request.host}"
        return web.json_response({"token": token, "url": f"{base}/s/{token}", "expires_in": self.LINK_TTL})

    async def link_redeem(self, request):
        if not self.lim.allow("redeem:" + self.ip(request), 30, 600):
            return web.json_response({"error": "too many attempts, try later"}, status=429)
        v = self.links.pop(request.match_info.get("t", ""), None)    # pop = single use
        if not v or v["exp"] < now():
            return web.json_response({"error": "link expired or already used"}, status=404)
        return web.json_response({"code": v["code"]})

    async def link_revoke(self, request):
        try:
            uid, _ = await self._account(request)
        except web.HTTPException as e:
            return web.json_response({"error": "bad account"}, status=e.status)
        gone = [t for t, v in self.links.items() if v["owner"] == uid]
        for t in gone:
            self.links.pop(t, None)
        return web.json_response({"revoked": len(gone)})

    async def link_page(self, request):
        t = request.match_info.get("t", "")
        v = self.links.get(t)
        if not v or v["exp"] < now():
            return web.Response(status=404, text="الرابط منتهي أو استُخدم من قبل", content_type="text/plain", charset="utf-8", headers={"Cache-Control": "no-store"})
        scheme = f"sawa://support/{t}"
        page = f"""<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>دعم عبر sawa</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0b10;color:#f1f3f9;font:16px/1.7 "Segoe UI",Tahoma,sans-serif}}
main{{max-width:360px;padding:32px;text-align:center}}h1{{font-size:22px;margin:18px 0 6px}}p{{color:#8b93a9;font-size:13px;margin:0 0 20px}}
a{{display:block;padding:14px;border-radius:14px;background:linear-gradient(135deg,#8d7dff,#6a58f5);color:#fff;text-decoration:none;font-weight:700}}
small{{display:block;color:#646c80;font-size:11px;margin-top:14px}}</style>
<main><h1>جلسة دعم عبر sawa</h1><p>افتح التطبيق للاتصال. الرابط يعمل مرة واحدة فقط وينتهي خلال ساعة.</p>
<a href="{scheme}">افتح sawa</a><small>لا يعمل الزر؟ ثبّت التطبيق ثم أعد فتح الرابط. لا تشاركه مع أحد غير من تثق به.</small></main></html>"""
        return web.Response(text=page, content_type="text/html", headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})

    async def ice(self, request):
        """Short-lived TURN credentials (coturn REST API) plus public STUN. No account token: the credentials are
        ephemeral and say nothing about who is calling whom."""
        if not self.lim.allow("ice:" + self.ip(request), 120, 60):
            return web.json_response({"error": "slow down"}, status=429)
        servers = []
        if self.stun:
            servers.append({"urls": self.stun})
        if self.turn_urls and self.turn_secret:
            expiry = int(now()) + self.turn_ttl
            username = f"{expiry}:{secrets.token_hex(6)}"
            credential = base64.b64encode(hmac.new(self.turn_secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
            servers.append({"urls": self.turn_urls, "username": username, "credential": credential})
        return web.json_response({"iceServers": servers, "ttl": self.turn_ttl}, headers={"Cache-Control": "no-store"})

    # ---- presence websocket ----------------------------------------------------------------
    async def presence(self, request):
        ws = web.WebSocketResponse(heartbeat=25, max_msg_size=64 * 1024)
        await ws.prepare(request)
        ip = self.ip(request)
        me = None
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    break
                try:
                    m = json.loads(msg.data)
                except ValueError:
                    continue
                t = m.get("t")
                if me is None:
                    if t != "hello":
                        break
                    if not self.lim.allow("hello:" + ip, 30, 60):
                        await ws.send_str(json.dumps({"t": "error", "reason": "too many attempts"}))
                        break
                    name = self.store.check(str(m.get("id", "")), m.get("token", ""))
                    if name is None:
                        await ws.send_str(json.dumps({"t": "error", "reason": "bad account"}))
                        break
                    me = str(m["id"])
                    old = self.online.get(me)
                    self.online[me] = ws
                    if old is not None and old is not ws:
                        asyncio.ensure_future(old.close(code=4000, message=b"replaced"))
                    await ws.send_str(json.dumps({"t": "ready", "id": me, "name": name, "missed": self.store.take_missed(me)}))
                    for frm, mid, ct, ts in self.store.inbox_list(me):   # messages that arrived while this account was offline
                        await ws.send_str(json.dumps({"t": "msg", "from": frm, "name": self.store.name(frm), "mid": mid, "ct": ct, "ts": ts}))
                    pend = self.by_user.get(me)
                    if pend and pend.callee == me and pend.state == "ringing" and pend.pending:   # woken by push: deliver the ringing call now
                        await ws.send_str(json.dumps(pend.pending)); pend.pending = None
                    continue
                await self.handle(me, m)
        finally:
            if me and self.online.get(me) is ws:
                del self.online[me]
                call = self.by_user.get(me)
                if call and call.state == "ringing":   # a ringing call whose party vanished ends now
                    other = call.callee if call.caller == me else call.caller
                    self.finish(call, "cancelled")
                    await self.push(other, {"t": "call-state", "call": call.id, "state": "cancelled"})
                elif call and call.state == "active":  # an active call survives a quick reconnect, not a vanished client
                    asyncio.ensure_future(self.end_if_gone(call, me))
        return ws

    async def end_if_gone(self, call, who):
        await asyncio.sleep(self.grace_s)
        if call.state == "active" and who not in self.online:
            other = call.callee if call.caller == who else call.caller
            self.finish(call, "ended")
            await self.push(other, {"t": "call-state", "call": call.id, "state": "ended"})

    async def handle(self, me, m):
        t = m.get("t")
        if t == "call":
            await self.do_call(me, str(m.get("to", "")).replace("-", "").replace(" ", ""))
        elif t in ("accept", "reject", "cancel", "end"):
            call = self.calls.get(m.get("call"))
            if not call or me not in (call.caller, call.callee):
                return
            other = call.callee if me == call.caller else call.caller
            if t == "accept" and me == call.callee and call.state == "ringing" and call.caller not in self.online:
                self.finish(call, "cancelled")
                await self.push(me, {"t": "call-state", "call": call.id, "state": "cancelled"})
            elif t == "accept" and me == call.callee and call.state == "ringing":
                call.state = "active"
                if call.timer:
                    call.timer.cancel()
                await self.push(call.caller, {"t": "call-state", "call": call.id, "state": "accepted"})
            elif t == "reject" and me == call.callee and call.state == "ringing":
                self.finish(call, "rejected")
                await self.push(call.caller, {"t": "call-state", "call": call.id, "state": "rejected"})
            elif t == "cancel" and me == call.caller and call.state == "ringing":
                self.finish(call, "cancelled")
                self.store.add_missed(call.callee, call.caller)
                await self.push(call.callee, {"t": "call-state", "call": call.id, "state": "cancelled"})
            elif t == "end":
                self.finish(call, "ended")
                await self.push(other, {"t": "call-state", "call": call.id, "state": "ended"})
        elif t == "lookup":
            if not self.lim.allow("lk:" + me, 20, 60):
                return
            uid = str(m.get("id", "")).replace("-", "").replace(" ", "")
            name = self.store.name(uid)
            await self.push(me, {"t": "user", "id": uid, "name": name})   # existence and name only: never whether the person is online
        elif t in ("block", "unblock"):
            self.store.block(me, str(m.get("id", "")), t == "block")
            await self.push(me, {"t": "blocked", "id": str(m.get("id", "")), "on": t == "block"})
        elif t == "pubkey":
            key = m.get("key")
            if isinstance(key, str) and 20 <= len(key) <= KEY_MAX and re.fullmatch(r"[A-Za-z0-9_.-]+", key):
                self.store.set_pubkey(me, key)
        elif t == "getkey":
            if not self.lim.allow("gk:" + me, 60, 60):
                return
            uid = str(m.get("id", "")).replace("-", "").replace(" ", "")
            await self.push(me, {"t": "key", "id": uid, "key": self.store.get_pubkey(uid) if self.store.name(uid) is not None else None})
        elif t == "msg":
            await self.do_msg(me, m)
        elif t == "ack":
            mids = [x for x in (m.get("mids") or [])[:100] if isinstance(x, str)]
            for frm, mid in self.store.inbox_ack(me, mids):
                await self.push(frm, {"t": "msg-state", "mid": mid, "to": me, "state": "delivered"})
        elif t == "name":
            self.store.set_name(me, str(m.get("name") or "").strip()[:NAME_MAX] or "مستخدم")
        elif t == "push":
            self.store.set_push(me, str(m.get("token") or "")[:512] or None)

    async def do_msg(self, me, m):
        to = str(m.get("to", "")).replace("-", "").replace(" ", "")
        mid, ct = m.get("mid"), m.get("ct")
        def st(state):
            return self.push(me, {"t": "msg-state", "mid": mid, "to": to, "state": state})
        if not (isinstance(mid, str) and re.fullmatch(r"[A-Za-z0-9_-]{8,40}", mid)):
            return
        if not (isinstance(ct, str) and 16 <= len(ct) <= MSG_CT_MAX and re.fullmatch(r"[A-Za-z0-9_-]+", ct)):
            return await st("rejected")
        if not self.lim.allow("msg:" + me, 40, 60):
            return await st("limited")
        if not re.fullmatch(r"\d{9}", to) or to == me or self.store.name(to) is None:
            return await st("unknown")
        if self.store.blocked(to, me):
            return await st("sent")      # silently dropped: the sender cannot tell they are blocked
        if self.store.inbox_add(to, me, mid, ct) != "ok":
            return await st("full")
        await st("sent")
        if not await self.push(to, {"t": "msg", "from": me, "name": self.store.name(me), "mid": mid, "ct": ct, "ts": now()}):
            await self.notify_offline(to, me, "msg")

    async def do_call(self, me, to):
        def state(s, call=None):
            return self.push(me, {"t": "call-state", "call": call.id if call else None, "state": s, "to": to})
        if not self.lim.allow("call:" + me, 8, 60) or not self.lim.allow(f"ring:{me}:{to}", 3, 60):
            return await state("limited")
        if to == me or self.store.name(to) is None:
            return await state("unknown")
        if self.store.blocked(to, me):
            return await state("offline")        # a blocked caller cannot tell it from "offline"
        if me in self.by_user or to in self.by_user:
            return await state("busy")
        sess = self.sig.new_session()
        call = Call(me, to, sess.id)
        self.calls[call.id] = call
        self.by_user[me] = self.by_user[to] = call
        incoming = {"t": "incoming", "from": me, "name": self.store.name(me), "call": call.id, "session": sess.id, "secret": sess.role_secret["controller"]}
        delivered = await self.push(to, incoming)
        if not delivered and await self.notify_offline(to, me):
            call.pending = incoming
        elif not delivered:
            self.finish(call, "offline")
            self.store.add_missed(to, me)
            return await state("offline")
        await self.push(me, {"t": "calling", "to": to, "name": self.store.name(to), "call": call.id, "session": sess.id, "secret": sess.role_secret["host"]})
        call.timer = asyncio.ensure_future(self.ring_timeout(call))

    async def sweeper(self):
        while True:
            await asyncio.sleep(60)
            for c in list(self.calls.values()):
                if now() - c.created > CALL_MAX_AGE:
                    self.finish(c, "ended")
                    continue
                s = self.sig.sessions.get(c.session)
                if c.state == "active" and s and all(b.ws is None for b in s.box.values()):
                    c.down = getattr(c, "down", None) or now()
                    if now() - c.down > 90:
                        for u in (c.caller, c.callee):
                            await self.push(u, {"t": "call-state", "call": c.id, "state": "ended"})
                        self.finish(c, "ended")
                else:
                    c.down = None
            self.lim.sweep()
            self.store.inbox_sweep()
            for t in [t for t, v in self.links.items() if v['exp'] < now()]:
                self.links.pop(t, None)

    # ---- app --------------------------------------------------------------------------------
    def make_app(self):
        app = self.sig.make_app()

        @web.middleware
        async def cors(request, handler):   # the apps run on their own origins; the API carries no cookies, only the account token
            if request.method == "OPTIONS":
                resp = web.Response(status=204)
            else:
                resp = await handler(request)
            origin = request.headers.get("Origin", "")
            if ALLOWED_ORIGIN.match(origin):   # only the apps' own origins may call the API from a page
                resp.headers["Access-Control-Allow-Origin"] = origin
                resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
                resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
                resp.headers["Vary"] = "Origin"
            return resp

        app.middlewares.append(cors)
        app.router.add_route("OPTIONS", "/api/{tail:.*}", lambda r: web.Response(status=204))
        app.router.add_get("/health", lambda r: web.json_response({"ok": True}))
        app.router.add_get("/api/ice", self.ice)
        app.router.add_get("/c/{n}", self.invite)
        app.router.add_get("/s/{t}", self.link_page)
        app.router.add_post("/api/link", self.link_create)
        app.router.add_post("/api/link/revoke", self.link_revoke)
        app.router.add_post("/api/link/{t}", self.link_redeem)
        app.router.add_post("/api/rotate", self.rotate)
        app.router.add_post("/api/report", self.report)
        app.router.add_post("/api/phone/start", self.phone_start)
        app.router.add_post("/api/phone/verify", self.phone_verify)
        async def debug_online(request):   # operator only: reachable from this machine directly, never through the tunnel/proxy
            if request.remote not in ("127.0.0.1", "::1") or "CF-Connecting-IP" in request.headers or "X-Forwarded-For" in request.headers:
                raise web.HTTPNotFound()
            return web.json_response([{"id": i, "name": self.store.name(i)} for i in self.online])

        app.router.add_get("/debug/online", debug_online)
        app.router.add_post("/api/register", self.register)
        app.router.add_get("/presence", self.presence)

        async def start(app):
            app["sweep"] = asyncio.create_task(self.sweeper())

        async def stop(app):
            app["sweep"].cancel()

        app.on_startup.append(start)
        app.on_cleanup.append(stop)
        return app


async def serve(hub, host, port):
    runner = web.AppRunner(hub.make_app(), shutdown_timeout=2.0, access_log=None)   # no access log: nothing about who connected is written
    await runner.setup()
    site = web.TCPSite(runner, host, port)
    await site.start()
    return runner, site._server.sockets[0].getsockname()[1]


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    ap.add_argument("--db", default=os.environ.get("PL_HUB_DB", "hub.db"))
    a = ap.parse_args()

    async def main():
        hub = Hub(a.db, trust_proxy=os.environ.get("PL_TRUST_PROXY") == "1")
        _, port = await serve(hub, a.host, a.port)
        print(f"sawa Hub on {a.host}:{port}", flush=True)
        await asyncio.Event().wait()

    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
