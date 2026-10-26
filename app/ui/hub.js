// sawa Hub client (protocol: hub/hub.py), shared by the desktop app and the phone app.
// The account is a generated number + token kept only on this device. Contacts and the call log never leave the device:
// the hub knows the number, the name and who is online.
const PLHub = (() => {
  const CFG = (typeof window !== "undefined" && window.PL_CONFIG) || {};
  const STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
  const store = {
    get(k, d) { try { const v = localStorage.getItem("pl_" + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("pl_" + k, JSON.stringify(v)); } catch (e) {} },
  };
  const fmt = (id) => String(id || "").replace(/\D/g, "").replace(/^(\d{3})(\d{3})(\d{3})$/, "$1-$2-$3");
  const norm = (s) => String(s || "").replace(/\D/g, "");
  const wsBase = (u) => String(u).replace(/\/+$/, "").replace(/^http/i, "ws");
  const httpBase = (u) => String(u).replace(/\/+$/, "").replace(/^ws/i, "http");
  const cleanUrl = (u) => String(u || "").trim().replace(/\/+$/, "");
  const hubMoves = {
    "https://fridge-societies-existence-suitable.trycloudflare.com": "https://sawa-hub.tailb71bf8.ts.net",
    "https://isolated-student-prizes-pointer.trycloudflare.com": "https://sawa-hub.tailb71bf8.ts.net",
  };
  // The account token travels to the hub: refuse plain http except on this machine or the local network.
  const okUrl = (u) => /^https:\/\//i.test(u) || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u);
  const b64 = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64 = (s) => decodeURIComponent(escape(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4))));

  function api(hubUrl, path) { return httpBase(hubUrl) + path; }

  async function post(hubUrl, path, body, timeout = 12000) {
    if (!okUrl(hubUrl)) throw new Error("insecure-hub");
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(api(hubUrl, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}), signal: ctl.signal });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "http-" + r.status);
      return j;
    } catch (e) {
      if (e.name === "AbortError") throw new Error("timeout");
      throw e;
    } finally { clearTimeout(timer); }
  }

  async function register(hubUrl, name) {
    const j = await post(hubUrl, "/api/register", { name: String(name || "").slice(0, 40) });
    if (!/^\d{9}$/.test(j.id) || !j.token) throw new Error("bad-register");
    return j;
  }

  const iceCache = { at: 0, hub: "", servers: null };
  async function ice(hubUrl) {
    if (!hubUrl || !okUrl(hubUrl)) return STUN;
    if (iceCache.servers && iceCache.hub === hubUrl && Date.now() - iceCache.at < 10 * 60 * 1000) return iceCache.servers;
    try {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
      const r = await fetch(api(hubUrl, "/api/ice"), { signal: ctl.signal });
      clearTimeout(timer);
      const j = await r.json();
      const servers = Array.isArray(j.iceServers) && j.iceServers.length ? j.iceServers : STUN;
      iceCache.at = Date.now(); iceCache.hub = hubUrl; iceCache.servers = servers;
      return servers;
    } catch (e) { return STUN; }
  }

  async function rotate(hubUrl, acct) {
    const j = await post(hubUrl, "/api/rotate", { id: acct.id, token: acct.token });
    if (!j.token) throw new Error("rotate-failed");
    const next = { ...acct, token: j.token };
    data.setAccount(next);
    return next;
  }

  // Temporary support links (/s/<token>): one use, one hour. The raw code stays on the hub only until redeemed.
  const linkCreate = (hubUrl, acct, code) => post(hubUrl, "/api/link", { id: acct.id, token: acct.token, code });
  const linkRedeem = (hubUrl, tok) => post(hubUrl, "/api/link/" + encodeURIComponent(tok), {});
  const linkRevoke = (hubUrl, acct) => post(hubUrl, "/api/link/revoke", { id: acct.id, token: acct.token });
  const phoneStart = (hubUrl, acct, phone) => post(hubUrl, "/api/phone/start", { id: acct.id, token: acct.token, phone });
  const phoneVerify = (hubUrl, acct, phone, code) => post(hubUrl, "/api/phone/verify", { id: acct.id, token: acct.token, phone, code });

  async function report(hubUrl, acct, target, reason) {
    return post(hubUrl, "/api/report", { id: acct.id, token: acct.token, target: norm(target), reason: String(reason || "") });
  }

  class Client {
    constructor(hubUrl, acct) {
      Object.assign(this, { hubUrl: cleanUrl(hubUrl), acct }); this.handlers = {}; this.stopped = false;
      this.attempts = 0; this.ws = null; this.ready = false; this.name = acct.name || "";
    }
    on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
    emit(ev, ...a) { (this.handlers[ev] || []).forEach((f) => f(...a)); }
    get signalUrl() { return wsBase(this.hubUrl) + "/ws"; }
    connect() {
      if (this.stopped) return;
      let ws;
      try { ws = this.ws = new WebSocket(wsBase(this.hubUrl) + "/presence"); } catch (e) { this.emit("state", "error"); return; }
      ws.onopen = () => ws.send(JSON.stringify({ t: "hello", id: this.acct.id, token: this.acct.token }));
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === "ready") { this.ready = true; this.attempts = 0; this.name = m.name || this.name; this.emit("state", "online"); }
        if (m.t === "error") { this.stopped = /bad account/.test(m.reason); this.emit("state", this.stopped ? "badaccount" : "error", m.reason); }
        this.emit(m.t, m);
      };
      ws.onclose = (ev) => {
        if (this.ws !== ws) return;
        this.ready = false;
        if (ev && ev.code === 4001) { this.stopped = true; this.emit("state", "badaccount", "token rotated"); return; }
        if (this.stopped) return;
        this.emit("state", "offline");
        setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.attempts++, 20000));
      };
    }
    reconnect() { if (this.ws) { try { this.ws.close(); } catch (e) {} } this.stopped = false; this.attempts = 0; this.connect(); }
    send(m) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
    call(to) { return this.send({ t: "call", to: norm(to) }); }
    accept(call) { return this.send({ t: "accept", call }); }
    reject(call) { return this.send({ t: "reject", call }); }
    cancel(call) { return this.send({ t: "cancel", call }); }
    end(call) { return this.send({ t: "end", call }); }
    lookup(id) { return this.send({ t: "lookup", id: norm(id) }); }
    block(id, on = true) { return this.send({ t: on ? "block" : "unblock", id: norm(id) }); }
    rename(name) { this.name = String(name || "").trim().slice(0, 40); return this.send({ t: "name", name: this.name }); }
    close() { this.stopped = true; if (this.ws) { try { this.ws.close(); } catch (e) {} } }
  }

  // ---- local data: account, hub address, contacts, blocked people, call log, preferences
  const data = {
    cfg: () => CFG,
    hubUrl() {
      const current = cleanUrl(store.get("hub", "")) || cleanUrl(CFG.hub || "");
      const moved = hubMoves[current];
      if (moved) store.set("hub", moved);
      return moved || current;
    },
    setHubUrl: (u) => store.set("hub", cleanUrl(u)),
    account: () => store.get("acct", null),
    setAccount: (a) => store.set("acct", a),
    setName(name) { const a = data.account(); if (a) data.setAccount({ ...a, name: String(name || "").slice(0, 40) }); },
    profilePhone: () => store.get("profile_phone", ""),
    setProfilePhone(phone) {
      const value = String(phone || "").trim().replace(/[^0-9+()\-\s]/g, "").slice(0, 24);
      store.set("profile_phone", value);
    },
    contacts: () => store.get("contacts", []),
    addContact(id, name) {
      const c = data.contacts().filter((x) => x.id !== norm(id));
      c.push({ id: norm(id), name: String(name || "").trim().slice(0, 60) || fmt(id), ts: Date.now() });
      c.sort((a, b) => a.name.localeCompare(b.name, "ar"));
      store.set("contacts", c);
    },
    removeContact(id) { store.set("contacts", data.contacts().filter((x) => x.id !== norm(id))); },
    nameOf(id) { const c = data.contacts().find((x) => x.id === norm(id)); return c ? c.name : null; },
    isContact: (id) => !!data.nameOf(id),
    // Private half of the end-to-end key for offline messages (see e2e.js). It travels in the account backup so a restored device can read old mail.
    e2eKey: () => store.get("e2e", null),
    setE2eKey: (k) => store.set("e2e", k),
    blocked: () => store.get("blocked", []),
    setBlocked(id, on) { const l = new Set(data.blocked()); on ? l.add(norm(id)) : l.delete(norm(id)); store.set("blocked", [...l]); },
    log: () => store.get("log", []),
    addLog(e) { const l = data.log(); l.unshift({ ...e, ts: Date.now() }); store.set("log", l.slice(0, 60)); },
    patchLog(callId, patch) { const l = data.log(); const e = l.find((x) => x.call === callId); if (e) { Object.assign(e, patch); store.set("log", l); } },
    clearLog: () => store.set("log", []),
    prefs: () => ({ allowUnknown: true, ring: true, simple: false, ringtone: "persistlink", notify: true, notifytone: "persistlink", ...store.get("prefs", {}) }),
    setPref(k, v) { store.set("prefs", { ...data.prefs(), [k]: v }); },
  };

  // ---- account transfer
  function payload() {
    const a = data.account(); if (!a) return null;
    const k = data.e2eKey();
    return { h: data.hubUrl(), i: a.id, t: a.token, n: a.name || "", ...(k && k.d ? { e: k } : {}) };
  }
  function backupCode() { const p = payload(); return p ? "PLA1." + b64(JSON.stringify(p)) : ""; }
  async function sealedBackup(pin) {
    const p = payload(); if (!p) throw new Error("no-account");
    if (!p.h) p.h = "";
    return PLSecure.seal(p, pin);
  }
  async function restore(code, pin) {
    const text = String(code || "").trim();
    let j;
    if (/^\s*PLA2\./.test(text)) {
      if (!pin) throw new Error("pin-needed");
      j = await PLSecure.open(text, pin);
    } else {
      const m = text.match(/PLA1\.[A-Za-z0-9_\-]+/);
      if (!m) throw new Error("bad-code");
      try { j = JSON.parse(unb64(m[0].slice(5))); } catch (e) { throw new Error("bad-code"); }
    }
    if (!/^\d{9}$/.test(String(j.i || "")) || !j.t) throw new Error("bad-code");
    if (j.h && !okUrl(j.h)) throw new Error("insecure-hub");
    if (j.h) data.setHubUrl(j.h);
    data.setAccount({ id: j.i, token: j.t, name: j.n || "" });
    if (j.e && typeof j.e.pub === "string" && typeof j.e.d === "string") data.setE2eKey({ pub: j.e.pub, d: j.e.d });
    return j;
  }

  // ---- contact QR ("PLC1." + {h,i,n}): adds a person without typing a 9-digit number
  function contactCode() {
    const a = data.account(); if (!a) return "";
    return "PLC1." + b64(JSON.stringify({ h: data.hubUrl(), i: a.id, n: a.name || "" }));
  }
  function parseContact(text) {
    const m = String(text || "").match(/PLC1\.[A-Za-z0-9_\-]+/);
    if (!m) throw new Error("bad-contact");
    const j = JSON.parse(unb64(m[0].slice(5)));
    if (!/^\d{9}$/.test(String(j.i || ""))) throw new Error("bad-contact");
    if (j.h && !okUrl(j.h)) throw new Error("insecure-hub");
    return { hub: j.h || "", id: j.i, name: j.n || "" };
  }

  return { Client, register, ice, rotate, report, linkCreate, linkRedeem, linkRevoke, phoneStart, phoneVerify, restore, backupCode, sealedBackup, contactCode, parseContact, data, fmt, norm, okUrl, cleanUrl, STUN };
})();
if (typeof module !== "undefined") module.exports = PLHub;
