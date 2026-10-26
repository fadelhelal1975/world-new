"""Hub test: two accounts, ring, accept, signaling relay through the call session, reject, offline, busy, block, limits."""
import asyncio, base64, hashlib, hmac, json, os, secrets, sys, tempfile, time
import aiohttp
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hub import Hub, serve

async def main():
    # A plain 0700 temp dir can be unreadable under some Windows sandboxes; a normal unique folder works everywhere.
    base = os.environ.get("PL_TEST_DB_DIR") or tempfile.gettempdir()
    os.makedirs(base, exist_ok=True)
    d = os.path.join(base, "pltest-" + secrets.token_hex(4))
    os.makedirs(d, exist_ok=True)
    hub = Hub(os.path.join(d, "t.db"))
    runner, port = await serve(hub, "127.0.0.1", 0)
    base = f"http://127.0.0.1:{port}"
    ok = lambda c, m: print(("PASS " if c else "FAIL ") + m) or bool(c)
    res = []
    async with aiohttp.ClientSession() as s:
        async def reg(n):
            r = await s.post(base + "/api/register", json={"name": n}); return await r.json()
        a, b, c = await reg("A"), await reg("B"), await reg("C")
        res.append(ok(len(a["id"]) == 9 and a["token"], "register gives a 9-digit id"))
        class FakeSms:
            def start(self, phone): return {"status": "pending", "to": phone}
            def check(self, phone, code): return phone == "+9647701234567" and code == "246810"
        hub.sms, hub.phone_hash_key = FakeSms(), b"phone-test-key"
        creds = {"id": a["id"], "token": a["token"], "phone": "+964 770 123 4567"}
        async with s.post(base + "/api/phone/start", json=creds) as rr:
            res.append(ok(rr.status == 200 and (await rr.json())["last4"] == "4567", "phone verification starts without storing the raw number"))
        async with s.post(base + "/api/phone/verify", json={**creds, "code": "000000"}) as rr:
            res.append(ok(rr.status == 400, "incorrect phone code is refused"))
        async with s.post(base + "/api/phone/verify", json={**creds, "code": "246810"}) as rr:
            res.append(ok(rr.status == 200 and (await rr.json())["last4"] == "4567", "phone code verifies and links the account"))
        async with s.post(base + "/api/phone/verify", json={"id": b["id"], "token": b["token"], "phone": "+9647701234567", "code": "246810"}) as rr:
            res.append(ok(rr.status == 409, "one phone cannot link to two accounts"))
        async def conn(x):
            ws = await s.ws_connect(base + "/presence"); await ws.send_json({"t": "hello", "id": x["id"], "token": x["token"]})
            m = await ws.receive_json(); assert m["t"] == "ready", m; return ws
        async def get(ws, t, to=3):
            while True:
                m = await asyncio.wait_for(ws.receive_json(), to)
                if m["t"] == t: return m
        wa, wb = await conn(a), await conn(b)
        bad = await s.ws_connect(base + "/presence"); await bad.send_json({"t": "hello", "id": a["id"], "token": "nope"})
        res.append(ok((await bad.receive_json())["t"] == "error", "wrong token refused"))
        # call + accept + signaling through the session
        await wa.send_json({"t": "call", "to": b["id"]})
        inc, calling = await get(wb, "incoming"), await get(wa, "calling")
        res.append(ok(inc["from"] == a["id"] and inc["name"] == "A" and inc["session"] == calling["session"], "callee rings with caller id/name and the same session"))
        await wb.send_json({"t": "accept", "call": inc["call"]})
        res.append(ok((await get(wa, "call-state"))["state"] == "accepted", "caller told accepted"))
        h = await s.ws_connect(base + "/ws"); await h.send_json({"t": "hello", "role": "host", "sessionId": calling["session"], "secret": calling["secret"]})
        k = await s.ws_connect(base + "/ws"); await k.send_json({"t": "hello", "role": "controller", "sessionId": inc["session"], "secret": inc["secret"]})
        await asyncio.sleep(.3)
        await h.send_json({"t": "data", "payload": {"k": "call", "v": 1}, "reliable": True})
        got = None
        for _ in range(6):
            m = await asyncio.wait_for(k.receive_json(), 3)
            if m["t"] == "data": got = m; break
        res.append(ok(got and got["payload"]["v"] == 1, "signaling relay works for the call session (host id+secret)"))
        wrong = await s.ws_connect(base + "/ws"); await wrong.send_json({"t": "hello", "role": "controller", "sessionId": inc["session"], "secret": "x" * 20})
        res.append(ok((await wrong.receive_json())["t"] == "error", "wrong session secret refused"))
        # busy while active
        await wc_call(None) if False else None
        wc = await conn(c)
        await wc.send_json({"t": "call", "to": b["id"]})
        res.append(ok((await get(wc, "call-state"))["state"] == "busy", "busy callee reported"))
        await wa.send_json({"t": "end", "call": calling["call"]})
        res.append(ok((await get(wb, "call-state"))["state"] == "ended", "end reaches the other side"))
        res.append(ok(calling["session"] not in hub.sig.sessions and not hub.calls, "session and call removed after end (nothing kept)"))
        # reject
        await wc.send_json({"t": "call", "to": b["id"]})
        i2 = await get(wb, "incoming"); await wb.send_json({"t": "reject", "call": i2["call"]})
        res.append(ok((await get(wc, "call-state"))["state"] == "rejected", "reject reaches the caller"))
        # block
        await wb.send_json({"t": "block", "id": c["id"]}); await get(wb, "blocked")
        await asyncio.sleep(1.1)
        await wc.send_json({"t": "call", "to": b["id"]})
        res.append(ok((await get(wc, "call-state"))["state"] == "offline", "blocked caller cannot ring and sees only 'offline'"))
        # offline + missed delivered once
        await wb.close(); await asyncio.sleep(.3)
        await wa.send_json({"t": "call", "to": b["id"]})
        res.append(ok((await get(wa, "call-state"))["state"] == "offline", "offline callee reported"))
        wb = await s.ws_connect(base + "/presence"); await wb.send_json({"t": "hello", "id": b["id"], "token": b["token"]})
        rd = await wb.receive_json()
        res.append(ok(len(rd["missed"]) == 1 and rd["missed"][0]["from"] == a["id"], "missed call delivered on reconnect"))
        await wb.close(); wb = await s.ws_connect(base + "/presence"); await wb.send_json({"t": "hello", "id": b["id"], "token": b["token"]})
        res.append(ok((await wb.receive_json())["missed"] == [], "missed list cleared after delivery"))
        # push wake-up: callee offline but reachable by push -> call stays ringing and is delivered when the phone connects
        async def fake_push(uid, caller): return True
        hub.notify_offline = fake_push
        await wb.close(); await asyncio.sleep(.3)
        await wa.send_json({"t": "call", "to": b["id"]})
        res.append(ok((await get(wa, "calling"))["to"] == b["id"], "caller keeps ringing while the callee is woken by push"))
        wb = await s.ws_connect(base + "/presence"); await wb.send_json({"t": "hello", "id": b["id"], "token": b["token"]})
        got = await get(wb, "incoming")
        res.append(ok(got["from"] == a["id"], "woken callee receives the pending incoming call"))
        await wb.send_json({"t": "reject", "call": got["call"]})
        res.append(ok((await get(wa, "call-state"))["state"] == "rejected", "pending call can be rejected"))
        del hub.notify_offline
        # lookup / unknown
        await wa.send_json({"t": "lookup", "id": b["id"]}); u = await get(wa, "user")
        res.append(ok(u["name"] == "B" and "online" not in u, "lookup shows the name but never whether the person is online"))
        await wa.send_json({"t": "call", "to": "123456789"})
        res.append(ok((await get(wa, "call-state"))["state"] == "unknown", "unknown number"))
        # --- hardening (from the review) ---
        hub.grace_s = 0.4; hub.lim.hits.clear()
        await wb.send_json({"t": "block", "id": c["id"]}); await get(wb, "blocked")   # keep c out of the way
        wa2 = wa
        await wa2.send_json({"t": "call", "to": b["id"]})
        i3, c3 = await get(wb, "incoming"), await get(wa2, "calling")
        await wb.send_json({"t": "accept", "call": i3["call"]}); await get(wa2, "call-state")
        res.append(ok(i3["secret"] != c3["secret"], "caller and callee get different role secrets"))
        swap = await s.ws_connect(base + "/ws"); await swap.send_json({"t": "hello", "role": "host", "sessionId": i3["session"], "secret": i3["secret"]})
        res.append(ok((await swap.receive_json())["t"] == "error", "callee's secret cannot join as the caller's role"))
        h3 = await s.ws_connect(base + "/ws"); await h3.send_json({"t": "hello", "role": "host", "sessionId": c3["session"], "secret": c3["secret"]})
        k3 = await s.ws_connect(base + "/ws"); await k3.send_json({"t": "hello", "role": "controller", "sessionId": i3["session"], "secret": i3["secret"]})
        await asyncio.sleep(.3)
        await h3.send_json({"t": "data", "payload": {"k": "ft-chunk", "d": "x"}, "reliable": True})   # not a signaling kind: dropped
        await h3.send_json({"t": "data", "payload": {"k": "mode", "call": True}, "reliable": True})
        seen = []
        for _ in range(8):
            try: m = await asyncio.wait_for(k3.receive_json(), 1.2)
            except Exception: break
            if m["t"] == "data": seen.append(m["payload"]["k"])
            if "mode" in seen: break
        res.append(ok(seen == ["mode"], "relay drops non-signaling kinds (files never ride the hub)"))
        await h3.send_str("{" + '"t":"data","payload":{"k":"call","x":"' + "A" * 70000 + '"}}')
        closed = False
        for _ in range(6):
            r = await asyncio.wait_for(h3.receive(), 3)
            if r.type != aiohttp.WSMsgType.TEXT: closed = True; break
        res.append(ok(closed, "an oversized relay message closes the socket"))
        await wb.close()                                   # callee vanishes mid-call
        res.append(ok((await get(wa2, "call-state", 4))["state"] == "ended", "active call ends after the grace period when a side vanishes"))
        res.append(ok(not hub.calls and c3["session"] not in hub.sig.sessions, "nothing left behind"))
        async with s.get(base + "/health", headers={"Origin": "https://evil.example"}) as rr:
            res.append(ok("Access-Control-Allow-Origin" not in rr.headers, "foreign website origin gets no CORS permission"))
        async with s.get(base + "/health", headers={"Origin": "https://app.persistlink.local"}) as rr:
            res.append(ok(rr.headers.get("Access-Control-Allow-Origin") == "https://app.persistlink.local", "the app's own origin is allowed"))
        # registration limit
        codes = [(await s.post(base + "/api/register", json={})).status for _ in range(6)]
        res.append(ok(429 in codes, "registration rate limited"))
        async with s.get(base + "/c/" + b["id"]) as rr:
            res.append(ok(rr.status == 200 and ("sawa://call/" + b["id"]) in await rr.text(), "shareable call link opens the app deep link"))
        async with s.get(base + "/c/000000000") as rr:
            res.append(ok(rr.status == 404, "call link for an unknown number is 404"))
        # --- temporary one-time support links ---
        creds = {"id": b["id"], "token": b["token"]}
        async with s.post(base + "/api/link", json={**creds, "code": "PL1.abcdef"}) as rr:
            L = await rr.json()
            res.append(ok(rr.status == 200 and "/s/" + L["token"] in L["url"] and L["expires_in"] == 3600, "support link created (1 hour)"))
        async with s.post(base + "/api/link", json={**creds, "token": "wrong", "code": "PL1.x"}) as rr:
            res.append(ok(rr.status == 401, "link creation needs the account token"))
        async with s.post(base + "/api/link", json={**creds, "code": "not-a-code"}) as rr:
            res.append(ok(rr.status == 400, "link creation refuses a non-support code"))
        for _ in range(2):
            async with s.get(base + "/s/" + L["token"]) as rr:
                txt = await rr.text()
                res.append(ok(rr.status == 200 and "sawa://support/" + L["token"] in txt and "PL1." not in txt, "link page opens the app and never shows the code (preview does not consume it)"))
        async with s.post(base + "/api/link/" + L["token"]) as rr:
            res.append(ok(rr.status == 200 and (await rr.json())["code"] == "PL1.abcdef", "redeem returns the code"))
        async with s.post(base + "/api/link/" + L["token"]) as rr:
            res.append(ok(rr.status == 404, "a link works only once"))
        async with s.get(base + "/s/" + L["token"]) as rr:
            res.append(ok(rr.status == 404, "a used link page is gone"))
        async with s.post(base + "/api/link", json={**creds, "code": "PL1.exp"}) as rr:
            L2 = await rr.json()
        hub.links[L2["token"]]["exp"] = 0
        async with s.post(base + "/api/link/" + L2["token"]) as rr:
            res.append(ok(rr.status == 404, "an expired link is refused"))
        async with s.post(base + "/api/link", json={**creds, "code": "PL1.rev"}) as rr:
            L3 = await rr.json()
        async with s.post(base + "/api/link/revoke", json=creds) as rr:
            res.append(ok(rr.status == 200 and (await rr.json())["revoked"] >= 1, "panic revokes the account's links"))
        async with s.post(base + "/api/link/" + L3["token"]) as rr:
            res.append(ok(rr.status == 404, "a revoked link is dead"))
        # --- offline encrypted messages (the hub only ever holds opaque ciphertext) ---
        ma, mb = await conn(a), await conn(b)
        KEY_A = "A" * 43 + "." + "B" * 43
        await ma.send_json({"t": "pubkey", "key": KEY_A}); await ma.send_json({"t": "pubkey", "key": "<script>"})
        await mb.send_json({"t": "getkey", "id": a["id"]})
        res.append(ok((await get(mb, "key"))["key"] == KEY_A, "a published public key can be fetched; a malformed one is ignored"))
        await mb.send_json({"t": "getkey", "id": "000000000"})
        res.append(ok((await get(mb, "key"))["key"] is None, "unknown account has no key"))
        CT = "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA"
        await ma.send_json({"t": "msg", "to": b["id"], "mid": "mid-live-0001", "ct": CT})
        res.append(ok((await get(ma, "msg-state"))["state"] == "sent", "sender is told the message was stored"))
        got = await get(mb, "msg")
        res.append(ok(got["from"] == a["id"] and got["ct"] == CT and got["mid"] == "mid-live-0001" and got["name"] == "A", "online recipient receives the ciphertext with the sender id"))
        await mb.send_json({"t": "ack", "mids": ["mid-live-0001"]})
        ds = await get(ma, "msg-state")
        res.append(ok(ds["state"] == "delivered" and ds["mid"] == "mid-live-0001", "ack tells the sender 'delivered'"))
        res.append(ok(hub.store.inbox_list(b["id"]) == [], "a delivered message is deleted from the hub"))
        await mb.close(); await asyncio.sleep(.3)
        for i in range(3):
            await ma.send_json({"t": "msg", "to": b["id"], "mid": f"mid-off-000{i}", "ct": CT}); await get(ma, "msg-state")
        await ma.send_json({"t": "msg", "to": b["id"], "mid": "mid-off-0000", "ct": CT}); await get(ma, "msg-state")
        res.append(ok(len(hub.store.inbox_list(b["id"])) == 3, "offline messages are queued (a resend of the same id is not duplicated)"))
        mb = await s.ws_connect(base + "/presence"); await mb.send_json({"t": "hello", "id": b["id"], "token": b["token"]})
        await mb.receive_json()
        q = [await asyncio.wait_for(mb.receive_json(), 3) for _ in range(3)]
        res.append(ok([x["mid"] for x in q] == ["mid-off-0000", "mid-off-0001", "mid-off-0002"], "queued messages arrive in order when the recipient comes online"))
        await mb.send_json({"t": "ack", "mids": [x["mid"] for x in q]})
        for _ in range(3): await get(ma, "msg-state")
        res.append(ok(hub.store.inbox_list(b["id"]) == [], "acked messages are gone"))
        await ma.send_json({"t": "msg", "to": b["id"], "mid": "mid-bad-0001", "ct": "<b>nope</b> not base64url!"})
        res.append(ok((await get(ma, "msg-state"))["state"] == "rejected", "non-ciphertext payload is rejected"))
        await ma.send_json({"t": "msg", "to": "000000000", "mid": "mid-unk-0001", "ct": CT})
        res.append(ok((await get(ma, "msg-state"))["state"] == "unknown", "message to an unknown account is refused"))
        await ma.send_json({"t": "msg", "to": b["id"], "mid": "mid-big-0001", "ct": "A" * 13000})
        res.append(ok((await get(ma, "msg-state"))["state"] == "rejected", "oversized message is rejected"))
        wc2 = await conn(c)
        await wc2.send_json({"t": "msg", "to": b["id"], "mid": "mid-blk-0001", "ct": CT})
        res.append(ok((await get(wc2, "msg-state"))["state"] == "sent" and hub.store.inbox_list(b["id"]) == [], "a blocked sender is silently dropped"))
        n_limited = 0
        for i in range(45):
            await ma.send_json({"t": "msg", "to": b["id"], "mid": f"mid-rate-{i:04d}", "ct": CT})
            if (await get(ma, "msg-state"))["state"] == "limited": n_limited += 1
        res.append(ok(n_limited >= 1, "message rate is limited per sender"))
        hub.store.db.execute("update inbox set ts=?", (time.time() - 15 * 86400,)); hub.store.inbox_sweep()
        res.append(ok(hub.store.inbox_list(b["id"]) == [], "undelivered messages expire after 14 days"))
        await ma.close(); await mb.close(); await wc2.close()
        # --- TURN / rotate / report ---
        async with s.get(base + "/api/ice") as rr:
            j = await rr.json()
            res.append(ok(rr.status == 200 and j["iceServers"] and any("stun:" in u for x in j["iceServers"] for u in x["urls"]), "ICE endpoint returns STUN"))
        hub.turn_urls, hub.turn_secret, hub.turn_ttl = ["turn:turn.example:3478?transport=udp"], "test-secret", 600
        async with s.get(base + "/api/ice") as rr:
            j = await rr.json(); turn = [x for x in j["iceServers"] if x.get("username")]
            u = turn[0]["username"] if turn else ""
            want = base64.b64encode(hmac.new(b"test-secret", u.encode(), hashlib.sha1).digest()).decode()
            res.append(ok(turn and turn[0]["credential"] == want and int(u.split(":")[0]) > time.time(), "TURN credentials are ephemeral and HMAC-signed"))
        old = a["token"]
        async with s.post(base + "/api/rotate", json={"id": a["id"], "token": old}) as rr:
            j = await rr.json()
        res.append(ok(rr.status == 200 and j.get("token") and j["token"] != old, "token rotation returns a new token"))
        bad2 = await s.ws_connect(base + "/presence"); await bad2.send_json({"t": "hello", "id": a["id"], "token": old})
        res.append(ok((await bad2.receive_json())["t"] == "error", "the old token stops working after rotation"))
        async with s.post(base + "/api/report", json={"id": c["id"], "token": c["token"], "target": b["id"], "reason": "spam"}) as rr:
            j = await rr.json()
        res.append(ok(rr.status == 200 and j.get("blocked") == b["id"] and hub.store.blocked(c["id"], b["id"]), "reporting blocks the reported account for the reporter"))
        res.append(ok(hub.store.reports() and hub.store.reports()[0][0] == c["id"], "report is recorded for operator review"))
    await runner.cleanup()
    print(f"{sum(res)}/{len(res)} passed")
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
