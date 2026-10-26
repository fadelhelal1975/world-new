// sawa app UI: local backend bridge, resumable signaling, WebRTC, calls, contacts and remote support.
const $ = (s) => document.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const K = new URLSearchParams(location.search).get("k") || "";

// ---------------------------------------------------------------- bridge to the local backend
const Bridge = {
  ws: null, id: 0, pending: new Map(), handlers: {},
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(`ws://${location.host}/bridge?k=${encodeURIComponent(K)}`);
      this.ws.onopen = res; this.ws.onerror = rej;
      this.ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.re != null) {
          const p = this.pending.get(m.re);
          if (p) { this.pending.delete(m.re); m.ok ? p.res(m.result) : p.rej(new Error(m.error)); }
        } else (this.handlers[m.ev] || []).forEach((f) => f(m));
      };
      this.ws.onclose = () => toast("انقطع الاتصال ببرنامج الخلفية، أعد تشغيل التطبيق", 8000);
    });
  },
  req(op, data = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, op, ...data }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  },
  fire(op, data = {}) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ op, ...data })); },
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); },
};

// ---------------------------------------------------------------- state
const S = {
  hello: null, role: null, sig: null, rtc: null, mic: false, cam: false, screen: null,
  shareInfo: null, code: null, fallbackTimer: null, standbyTimer: null, usingFallback: false,
  inputCount: 0, remoteKinds: [], allowControl: true, allowFiles: true, callMode: false,
  hubCall: false, callCtx: null, cameFrom: "calls", pendingVideo: false, pendingScreen: false,
  callTimer: null, callT0: 0, statusText: "", safety: "", marks: {}, t0: 0, callDuration: 0,
  sessionStart: 0, sessionTx: new Set(), netWarned: 0,
};
const H = { c: null, pendingAdd: null, pendingLookup: null, incoming: null, ring: null };
const A = { config: {}, account: null, online: false, ice: null };

// ---------------------------------------------------------------- helpers
let toastTimer = 0;
function toast(text, ms = 3600, kind = "") {
  const t = $("#toast"); t.textContent = text; t.className = "toast show " + kind;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = "toast " + kind), ms);
}
function initials(name) {
  const s = String(name || "").trim();
  if (!s) return "PL";
  const parts = s.split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : s.slice(0, 2)).toUpperCase();
}
function paintAvatar(el, name, id) {
  if (!el) return;
  el.textContent = initials(name);
  if (id) { const h = [...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % 4; el.dataset.hue = h; }
}
function setText(sel, text) { const el = $(sel); if (el) el.textContent = text; }
function setIcon(btn, name) { const u = btn && btn.querySelector("use"); if (u) u.setAttribute("href", "#i-" + name); }
function fmtBytes(n) { return n == null ? "?" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB"; }
function fmtDuration(s) { s = Math.max(0, Math.round(s)); const p = (n) => String(n).padStart(2, "0"); return (s >= 3600 ? p(Math.floor(s / 3600)) + ":" : "") + p(Math.floor(s / 60) % 60) + ":" + p(s % 60); }
function timeAgo(ts) {
  const d = Math.max(0, Date.now() - Number(ts || 0)) / 1000;
  if (d < 60) return "الآن"; if (d < 3600) return "قبل " + Math.round(d / 60) + " د";
  if (d < 86400) return "قبل " + Math.round(d / 3600) + " س";
  if (d < 172800) return "أمس";
  return new Date(ts).toLocaleDateString("ar", { day: "numeric", month: "short" });
}
function setMeta(el, parts) {
  el.textContent = "";
  parts.filter(Boolean).forEach((t, i) => {
    if (i) el.append(" · ");
    const b = document.createElement("bdi"); b.textContent = t; el.append(b);
  });
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
async function copy(text, ok = "تم النسخ") {
  try { await navigator.clipboard.writeText(text); toast(ok); }
  catch (e) { try { const t = document.createElement("textarea"); t.value = text; document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); toast(ok); } catch (x) { toast("تعذّر النسخ", 3000, "err"); } }
}
function escapeHtml(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function safeMsg(e) {
  const m = String(e && e.message || e || "");
  return { "insecure-hub": "عنوان الخادم يجب أن يبدأ بـ https (أو localhost)", "timeout": "انتهت مهلة الاتصال بالخادم", "pin-needed": "أدخل رمز PIN أولاً", "bad-pin": "رمز PIN غير صحيح", "bad-code": "الرمز غير صالح", "bad-register": "تعذّر إنشاء الحساب" }[m] || m;
}

// ---------------------------------------------------------------- navigation
const PAGES = {
  calls: ["المكالمات", "اتصل بمن تثق به، بجودة واضحة وخصوصية كاملة"],
  contacts: ["جهات الاتصال", "أرقامك المحفوظة على هذا الجهاز فقط"],
  support: ["الدعم عن بُعد", "شارك شاشتك أو ساعد شخصاً على جهازه"],
  files: ["الملفات", "نقل مباشر بين الأجهزة وإدارة التحميلات"],
  messages: ["الرسائل", "رسائل مشفّرة طرفاً لطرف، تصل حتى لو كان الطرف الآخر مغلقاً"],
  settings: ["الإعدادات", "الحساب، الأمان، الشبكة والملفات"],
};
function applySimple() {
  const on = !!PLHub.data.prefs().simple;
  document.body.classList.toggle("simple", on);
  const cb = $("#pref-simple"); if (cb) cb.checked = on;
  const th = $("#pref-theme"); if (th) th.value = PLHub.data.prefs().theme || "dark";
}
function show(view) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  $$(".nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  const meta = PAGES[view];
  if (meta) { setText("#page-title", meta[0]); setText("#page-sub", meta[1]); }
  document.body.dataset.view = view;
  if (view !== "session") {
    document.body.classList.remove("in-session");
    if (S.callMode) setCallMode(false);
  } else document.body.classList.add("in-session");
  if (view === "files") renderTransfers();
  if (view === "messages") { renderMsgList(); renderMsgThread(); }
}
function toggleSessionSide(force) {
  const s = $("#session-side"); if (!s) return;
  s.hidden = force == null ? !s.hidden : !force;
}

// ---------------------------------------------------------------- modal
let modalClose = null;
function closeModal() { if (modalClose) { const f = modalClose; modalClose = null; f(); } }
function openModal({ title, sub, body, actions = [], wide = false, onClose }) {
  closeModal();
  const root = $("#modal-root"); root.hidden = false; root.textContent = "";
  const box = el("div", "modal" + (wide ? " wide" : ""));
  const head = el("div", "modal-head");
  const txt = el("div"); txt.append(el("h2", null, title)); if (sub) txt.append(el("p", null, sub));
  const closeBtn = el("button", "modal-close"); closeBtn.innerHTML = '<svg class="i"><use href="#i-x"/></svg>';
  closeBtn.onclick = closeModal; head.append(txt, closeBtn);
  const bodyEl = el("div", "modal-body");
  if (typeof body === "string") bodyEl.innerHTML = body; else if (body) bodyEl.append(body);
  box.append(head, bodyEl);
  if (actions.length) {
    const row = el("div", "modal-actions");
    for (const a of actions) {
      const b = el("button", "btn " + (a.class || "ghost"), a.label);
      b.onclick = async () => {
        b.disabled = true;
        try { const r = a.onClick ? await a.onClick() : true; if (r !== false) closeModal(); }
        catch (e) { toast(safeMsg(e), 4200, "err"); }
        finally { b.disabled = false; }
      };
      row.append(b);
    }
    box.append(row);
  }
  root.append(box);
  const done = () => {
    root.hidden = true; root.textContent = "";
    document.removeEventListener("keydown", onKey);
    if (onClose) onClose();
  };
  modalClose = done;
  const onKey = (e) => { if (e.key === "Escape") closeModal(); };
  document.addEventListener("keydown", onKey);
  root.onclick = (e) => { if (e.target === root) closeModal(); };
  setTimeout(() => { const inp = box.querySelector("input, textarea"); if (inp) inp.focus(); }, 30);
  return box;
}
function askPin(title, sub = "6 أرقام على الأقل. لا نستطيع استعادته إن نسيته.") {
  return new Promise((resolve) => {
    let settled = false;
    const wrap = el("div");
    wrap.innerHTML = '<label class="field"><span>رمز PIN</span><input id="ask-pin" class="pin-input" type="password" inputmode="numeric" maxlength="32" autocomplete="off"></label><div class="msg" id="ask-pin-msg"></div>';
    openModal({
      title, sub, body: wrap, actions: [
        { label: "إلغاء", class: "ghost", onClick: () => { settled = true; resolve(null); } },
        { label: "تأكيد", class: "primary", onClick: () => {
          const v = wrap.querySelector("#ask-pin").value.trim();
          if (v.length < 6) { wrap.querySelector("#ask-pin-msg").textContent = "6 خانات على الأقل"; return false; }
          settled = true; resolve(v);
        } },
      ],
      onClose: () => { if (!settled) resolve(null); },
    });
  });
}
function askConfirm(title, text, okLabel = "تأكيد", danger = true) {
  return new Promise((resolve) => {
    let settled = false;
    openModal({ title, body: `<p>${text}</p>`, actions: [
      { label: "إلغاء", class: "ghost", onClick: () => { settled = true; resolve(false); } },
      { label: okLabel, class: danger ? "danger" : "primary", onClick: () => { settled = true; resolve(true); } },
    ], onClose: () => { if (!settled) resolve(false); } });
  });
}

// ---------------------------------------------------------------- theme/account render
function renderAccount() {
  const a = PLHub.data.account();
  A.account = a;
  const name = a ? (a.name || "مستخدم") : "بدون حساب";
  const num = a ? PLHub.fmt(a.id) : "أنشئ حساباً للمكالمات";
  [["#identity-name", name], ["#me-name", name], ["#set-name-label", name], ["#card-name", name], ["#ob-me-name", name]].forEach(([k, v]) => setText(k, v));
  [["#identity-number", num], ["#me-number", num], ["#set-number", num], ["#card-number", num], ["#ob-number", num]].forEach(([k, v]) => setText(k, v));
  for (const k of ["#identity-avatar", "#me-avatar", "#set-avatar", "#card-avatar", "#ob-avatar"]) paintAvatar($(k), name, a && a.id);
  if (a) { $("#set-name").value = a.name || ""; $("#me-backup").value = PLHub.backupCode(); }
  else { $("#set-name").value = ""; }
  const online = A.online;
  $("#identity-dot").classList.toggle("online", online);
  setText("#identity-state", !a ? "الدعم عن بعد متاح دون حساب" : online ? "متصل وجاهز للمكالمات" : "غير متصل بالخادم");
  renderContacts(); renderLog(); renderQuick(); loadMyQr();
}
function setNet(state, text) {
  const p = $("#net-pill"); p.className = "net-pill " + state;
  setText("#net-text", text);
  if (state === "online") setText("#me-state", "متصل"); else if (state === "offline") setText("#me-state", "غير متصل، إعادة المحاولة…");
}

// ---------------------------------------------------------------- onboarding
function openOnboarding(step = 1) {
  $("#onboarding").hidden = false; $("#shell").hidden = true;
  $("#ob-step-1").hidden = step !== 1; $("#ob-step-2").hidden = step !== 2;
  const hub = PLHub.data.hubUrl() || (A.config && A.config.hub) || "";
  if (hub && !PLHub.data.hubUrl()) PLHub.data.setHubUrl(hub);
  $("#ob-server-row").hidden = !!hub;
  if (!$("#ob-server").value) $("#ob-server").value = hub;
  if (!$("#ob-name").value) $("#ob-name").value = localStorage.getItem("pl_name") || "";
  if (!PLHub.data.account()) setTimeout(() => $("#ob-name").focus(), 80);
}
function closeOnboarding() { $("#onboarding").hidden = true; $("#shell").hidden = false; }
function obMsg(t, err = false) { const e = $("#ob-msg"); e.textContent = t; e.className = "msg" + (err ? " err" : ""); }
async function createAccount() {
  const name = $("#ob-name").value.trim().slice(0, 40) || "مستخدم";
  let hub = (A.config.hub || PLHub.data.hubUrl() || $("#ob-server").value || "").trim();
  if (!hub) { $("#ob-server-row").hidden = false; $("#ob-server").focus(); return obMsg("أدخل عنوان الخادم أولاً", true); }
  if (!PLHub.okUrl(hub)) return obMsg("العنوان يجب أن يبدأ بـ https://", true);
  const btn = $("#ob-create"); btn.disabled = true; obMsg("جارٍ إنشاء رقمك…");
  try {
    const acct = await PLHub.register(hub, name);
    PLHub.data.setHubUrl(hub); PLHub.data.setAccount(acct); localStorage.setItem("pl_name", name);
    obMsg(""); showOnboardingDone(acct);   // the hub connects once, when the user taps "ابدأ الاستخدام"
  } catch (e) { obMsg("تعذّر الاتصال: " + safeMsg(e), true); }
  finally { btn.disabled = false; }
}
function showOnboardingDone(acct) {
  paintAvatar($("#ob-avatar"), acct.name || "مستخدم", acct.id);
  setText("#ob-me-name", acct.name || "مستخدم");
  setText("#ob-number", PLHub.fmt(acct.id));
  $("#ob-step-1").hidden = true; $("#ob-step-2").hidden = false;
}
async function finishOnboarding() { closeOnboarding(); show("calls"); await hubInit(); }
async function restoreAccount(code) {
  code = String(code || "").trim();
  if (!code) return;
  try {
    let j;
    if (PLSecure.isLocked(code)) {
      const pin = await askPin("رمز الاستعادة محمي", "أدخل رمز PIN الذي اخترته مع هذا الرمز.");
      if (!pin) return;
      j = await PLHub.restore(code, pin);
    } else j = await PLHub.restore(code);
    localStorage.setItem("pl_skipped", "0");
    closeOnboarding(); await hubInit(); show("calls");
    toast("تم استرجاع الحساب " + PLHub.fmt(j.i));
  } catch (e) { obMsg(safeMsg(e), true); toast(safeMsg(e), 4500, "err"); }
}
async function skipOnboarding() {
  localStorage.setItem("pl_skipped", "1");
  closeOnboarding(); show("support"); await hubInit();
  toast("يمكنك إنشاء حساب في أي وقت من زر «مكالمة جديدة»");
}

// ---------------------------------------------------------------- contacts & log
function contactList() {
  const q = ($("#contact-search").value || "").trim().toLowerCase();
  return PLHub.data.contacts().filter((c) => !q || c.name.toLowerCase().includes(q) || PLHub.fmt(c.id).includes(q) || c.id.includes(q));
}
function actionBtn(icon, title, fn, danger = false) {
  const b = el("button", "icon-action" + (danger ? " danger" : "")); b.title = title;
  b.innerHTML = `<svg class="i"><use href="#i-${icon}"/></svg>`; b.onclick = fn; return b;
}
function renderContacts() {
  const box = $("#contacts"); if (!box) return;
  const all = PLHub.data.contacts(), list = contactList();
  box.textContent = "";
  setText("#contact-count", String(all.length).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]));
  $("#contacts-empty").hidden = all.length > 0;
  box.hidden = all.length === 0;
  for (const ct of list) {
    const row = el("div", "item"); row.dataset.id = ct.id;
    const av = el("span", "avatar"); paintAvatar(av, ct.name, ct.id);
    const grow = el("div", "grow");
    grow.append(el("div", "title", ct.name), el("div", "sub", PLHub.fmt(ct.id)));
    const acts = el("div", "actions");
    acts.append(
      actionBtn("phone", "مكالمة صوتية", () => dial(ct.id)),
      actionBtn("video", "مكالمة فيديو", () => dial(ct.id, true)),
      actionBtn("chat", "رسالة", () => { show("messages"); msgOpen(ct.id); }),
      actionBtn("more", "خيارات", () => contactMenu(ct)),
    );
    row.append(av, grow, acts); box.append(row);
  }
  if (all.length && !list.length) box.append(el("div", "empty", "لا نتائج مطابقة"));
}
function renderQuick() {
  const box = $("#quick-contacts"); if (!box) return;
  const list = PLHub.data.contacts().slice(0, 6); box.textContent = "";
  if (!list.length) {
    const b = el("button", "quick-person add");
    b.innerHTML = '<span class="avatar"><svg class="i"><use href="#i-user-plus"/></svg></span><span class="nm"><strong>أضف جهة اتصال</strong><small>برقم أو QR</small></span>';
    b.onclick = addContactDialog; box.append(b); return;
  }
  for (const ct of list) {
    const b = el("button", "quick-person");
    const av = el("span", "avatar"); paintAvatar(av, ct.name, ct.id);
    const nm = el("span", "nm"); nm.append(el("strong", null, ct.name), el("small", null, PLHub.fmt(ct.id)));
    const ic = el("span"); ic.innerHTML = '<svg class="i"><use href="#i-phone"/></svg>';
    b.append(av, nm, ic); b.onclick = () => dial(ct.id); box.append(b);
  }
}
function renderLog() {
  const box = $("#calllog"); if (!box) return;
  const log = PLHub.data.log(); box.textContent = "";
  if (!log.length) { box.append(el("div", "empty", "لا مكالمات بعد. ابدأ واحدة من جهات الاتصال.")); return; }
  for (const e of log.slice(0, 18)) {
    const name = PLHub.data.nameOf(e.id) || e.name || PLHub.fmt(e.id);
    const row = el("div", "item");
    const icon = el("span", "avatar sm call-icon " + (e.dir === "missed" ? "missed" : e.dir));
    icon.innerHTML = '<svg class="i"><use href="#i-phone"/></svg>';
    const grow = el("div", "grow");
    grow.append(el("div", "title", name), el("div", "sub", `${e.dir === "in" ? "واردة" : e.dir === "out" ? "صادرة" : "فائتة"} · ${timeAgo(e.ts)}${e.duration ? " · " + fmtDuration(e.duration) : ""}`));
    const acts = el("div", "actions");
    acts.append(actionBtn("phone", "إعادة الاتصال", () => dial(e.id)), actionBtn("video", "فيديو", () => dial(e.id, true)));
    row.append(icon, grow, acts); box.append(row);
  }
}
function contactMenu(ct) {
  const wrap = el("div", "choice-list");
  const opts = [
    ["phone", "مكالمة صوتية", "اتصال مشفّر", () => { closeModal(); dial(ct.id); }],
    ["video", "مكالمة فيديو", "صوت وصورة", () => { closeModal(); dial(ct.id, true); }],
    ["copy", "نسخ الرقم", PLHub.fmt(ct.id), () => copy(PLHub.fmt(ct.id))],
    ["alert", "إبلاغ وحظر", "يمنع هذا الرقم من الاتصال بك", () => { closeModal(); reportContact(ct); }],
    ["trash", "حذف جهة الاتصال", "من هذا الجهاز فقط", async () => { if (await askConfirm("حذف جهة الاتصال", `حذف ${ct.name} من جهات اتصالك؟`, "حذف")) { PLHub.data.removeContact(ct.id); renderContacts(); renderQuick(); toast("تم الحذف"); } }],
  ];
  for (const [icon, title, sub, fn] of opts) {
    const b = el("button", "choice"); b.innerHTML = `<svg class="i"><use href="#i-${icon}"/></svg><span><strong>${title}</strong><small>${sub}</small></span>`;
    b.onclick = fn; wrap.append(b);
  }
  openModal({ title: ct.name, sub: PLHub.fmt(ct.id), body: wrap });
}
async function reportContact(ct) {
  const reasons = ["مضايقة أو تهديد", "رسائل أو مكالمات غير مرغوبة", "انتحال شخصية", "محتوى غير لائق", "سبب آخر"];
  const wrap = el("div", "choice-list");
  let picked = reasons[0];
  reasons.forEach((r, i) => {
    const b = el("button", "choice" + (i === 0 ? " picked" : "")); b.innerHTML = `<svg class="i"><use href="#i-alert"/></svg><span><strong>${r}</strong></span>`;
    b.onclick = () => { picked = r; [...wrap.children].forEach((c) => c.classList.remove("picked")); b.classList.add("picked"); };
    wrap.append(b);
  });
  wrap.append(el("div", "warn-box", "سيُحظر الرقم فوراً، ويُسجّل البلاغ لدى مشغّل الخادم للمراجعة. لا يُبلّغ الطرف الآخر بذلك."));
  openModal({ title: "إبلاغ عن " + ct.name, sub: PLHub.fmt(ct.id), body: wrap, actions: [
    { label: "إلغاء", class: "ghost" },
    { label: "إبلاغ وحظر", class: "danger", onClick: async () => {
      const acct = PLHub.data.account(), url = PLHub.data.hubUrl();
      if (!acct) throw new Error("no-account");
      await PLHub.report(url, acct, ct.id, picked);
      PLHub.data.setBlocked(ct.id, true); H.c && H.c.block(ct.id, true);
      toast("تم الإبلاغ وحظر الرقم"); renderContacts();
    } },
  ] });
}

// ---------------------------------------------------------------- add contact / QR
function addContactDialog() {
  if (!PLHub.data.account()) { openOnboarding(); return; }
  const wrap = el("div");
  wrap.innerHTML = `
    <label class="field"><span>الرقم (9 أرقام)</span><input id="ac-num" dir="ltr" inputmode="numeric" placeholder="000-000-000" maxlength="14"></label>
    <label class="field"><span>الاسم (اختياري)</span><input id="ac-name" placeholder="اسم الشخص"></label>
    <div id="ac-msg" class="msg"></div>
    <div class="or"><span>أو</span></div>
    <label class="field"><span>رمز بطاقة PLC1 من تطبيق الطرف الآخر</span><textarea id="ac-code" rows="2" dir="ltr" placeholder="PLC1...." spellcheck="false"></textarea></label>`;
  openModal({ title: "إضافة جهة اتصال", sub: "تُحفظ الأسماء على جهازك فقط، ولا تُرسل للخادم.", body: wrap, actions: [
    { label: "إلغاء", class: "ghost" },
    { label: "إضافة", class: "primary", onClick: async () => {
      const code = wrap.querySelector("#ac-code").value.trim();
      if (code) {
        const c = PLHub.parseContact(code);
        PLHub.data.addContact(c.id, c.name || PLHub.fmt(c.id)); renderContacts(); renderQuick(); toast("أُضيفت " + (c.name || PLHub.fmt(c.id)));
        return;
      }
      const id = PLHub.norm(wrap.querySelector("#ac-num").value);
      if (id.length !== 9) { wrap.querySelector("#ac-msg").textContent = "الرقم يجب أن يكون 9 أرقام"; return false; }
      if (!H.c || !H.c.ready) { wrap.querySelector("#ac-msg").textContent = "غير متصل بالخادم"; return false; }
      const name = wrap.querySelector("#ac-name").value.trim();
      const found = await lookupContact(id);
      if (!found || found.name == null) { wrap.querySelector("#ac-msg").textContent = "هذا الرقم غير موجود"; return false; }
      PLHub.data.addContact(id, name || found.name); renderContacts(); renderQuick(); toast("تمت الإضافة");
    } },
  ] });
}
function lookupContact(id) {
  return new Promise((resolve) => {
    H.pendingLookup = { id, resolve };
    setTimeout(() => { if (H.pendingLookup && H.pendingLookup.id === id) { H.pendingLookup = null; resolve(null); } }, 8000);
    H.c.lookup(id);
  });
}
async function loadMyQr() {
  const a = PLHub.data.account(); if (!a) return;
  const box = $("#my-qr"); if (!box) return;
  try {
    const svg = await Bridge.req("qr", { text: PLHub.contactCode() });
    if (box.innerHTML !== svg) box.innerHTML = svg;
  } catch (e) { box.innerHTML = '<span class="muted small">تعذّر إنشاء الرمز</span>'; }
}
async function showMyQr() {
  const a = PLHub.data.account();
  if (!a) return openOnboarding();
  const wrap = el("div");
  wrap.innerHTML = `<div class="qr-box" id="mq-box"><span class="muted small">جارٍ التحميل…</span></div><p class="muted small" style="text-align:center">امسح هذا الرمز من تطبيق الطرف الآخر لإضافتك فوراً، أو شارك رقمك <bdi dir="ltr">${PLHub.fmt(a.id)}</bdi>.</p><div class="code-row" style="margin-top:10px"><input id="mq-code" readonly dir="ltr" value="${PLHub.contactCode()}"><button id="mq-copy" class="btn icon" title="نسخ"><svg class="i"><use href="#i-copy"/></svg></button></div>`;
  openModal({ title: "بطاقتي", sub: "من يملك هذا الرمز يضيفك كجهة اتصال، ولا يستطيع الاتصال بك من دون موافقتك.", body: wrap, wide: true });
  try { wrap.querySelector("#mq-box").innerHTML = await Bridge.req("qr", { text: PLHub.contactCode() }); } catch (e) {}
  wrap.querySelector("#mq-copy").onclick = () => copy(PLHub.contactCode());
}

// ---------------------------------------------------------------- account security
async function createBackup() {
  const a = PLHub.data.account(); if (!a) return openOnboarding();
  const wrap = el("div");
  wrap.innerHTML = '<p>اختر رمز PIN (6 أرقام على الأقل). سيُشفَّر رمز الاستعادة به، فلا يكفي تسريب الصورة وحدها.</p><label class="field"><span>رمز PIN</span><input id="bk-pin" class="pin-input" type="password" inputmode="numeric" maxlength="32" autocomplete="off"></label><label class="field"><span>تأكيد PIN</span><input id="bk-pin2" class="pin-input" type="password" inputmode="numeric" maxlength="32" autocomplete="off"></label><div class="msg" id="bk-msg"></div>';
  openModal({ title: "رمز استعادة محمي", body: wrap, actions: [
    { label: "إلغاء", class: "ghost" },
    { label: "إنشاء الرمز", class: "primary", onClick: async () => {
      const p1 = wrap.querySelector("#bk-pin").value, p2 = wrap.querySelector("#bk-pin2").value;
      if (p1.length < 6) { wrap.querySelector("#bk-msg").textContent = "6 خانات على الأقل"; return false; }
      if (p1 !== p2) { wrap.querySelector("#bk-msg").textContent = "الرقمان غير متطابقين"; return false; }
      const code = await PLHub.sealedBackup(p1);
      showBackupCode(code);
      return false;   // showBackupCode() replaced this modal: do not let the old action close the new one
    } },
  ] });
}
async function showBackupCode(code) {
  const wrap = el("div");
  wrap.innerHTML = `<div class="warn-box"><svg class="i"><use href="#i-alert"/></svg><span>هذا الرمز يمنح من يحمله حسابك. احفظه في مكان آمن ولا تشاركه. لن نستطيع استعادته إذا نسيت PIN.</span></div><div class="code-block" id="bk-code"></div><div class="qr-box" id="bk-qr"><span class="muted small">جارٍ إنشاء QR…</span></div>`;
  wrap.querySelector("#bk-code").textContent = code;
  openModal({ title: "رمز الاستعادة", sub: "PLA2 مشفّر بـ PIN", body: wrap, wide: true, actions: [
    { label: "نسخ الرمز", class: "ghost", onClick: () => { copy(code); return false; } },
    { label: "تم", class: "primary" },
  ] });
  try { wrap.querySelector("#bk-qr").innerHTML = await Bridge.req("qr", { text: code }); } catch (e) {}
}
async function rotateToken() {
  if (!PLHub.data.account()) return openOnboarding();
  if (!(await askConfirm("تسجيل خروج الأجهزة الأخرى", "سيُولَّد مفتاح جديد للحساب وتتوقف النسخ القديمة من العمل فوراً. سيبقى هذا الجهاز متصلاً.", "توليد مفتاح جديد", false))) return;
  try {
    const next = await PLHub.rotate(PLHub.data.hubUrl(), PLHub.data.account());
    connectHub(); renderAccount(); toast("تم توليد مفتاح جديد للحساب");
  } catch (e) { toast("تعذّر: " + safeMsg(e), 4500, "err"); }
}

// ---------------------------------------------------------------- hub client
function connectHub() {
  const url = PLHub.data.hubUrl(), acct = PLHub.data.account();
  if (!url || !acct) { A.online = false; setNet("offline", "بدون حساب"); renderAccount(); return; }
  if (H.c) H.c.close();
  A.online = false; setNet("offline", "جارٍ الاتصال…");
  const c = H.c = new PLHub.Client(url, acct);
  H.c.on("state", (st) => {
    A.online = st === "online";
    setNet(st === "online" ? "online" : st === "badaccount" ? "error" : "offline", st === "online" ? "متصل" : st === "badaccount" ? "الحساب غير صالح" : "غير متصل");
    renderAccount();
  });
  H.c.on("ready", (m) => {
    (m.missed || []).forEach((x) => PLHub.data.addLog({ dir: "missed", id: x.from, name: x.name }));
    if (m.name) { PLHub.data.setName(m.name); }
    renderAccount(); renderLog();
  });
  H.c.on("incoming", onIncoming);
  H.c.on("calling", (m) => startHubSession(m, "host"));
  H.c.on("call-state", onCallState);
  H.c.on("user", (m) => {
    if (H.pendingLookup && H.pendingLookup.id === m.id) { const f = H.pendingLookup; H.pendingLookup = null; f.resolve(m); }
    const p = H.pendingAdd; if (p && p.id === m.id) { H.pendingAdd = null; if (m.name == null) toast("هذا الرقم غير موجود", 3000, "err"); }
  });
  H.c.on("blocked", (m) => PLHub.data.setBlocked(m.id, m.on));
  PLM.attach(c);
  H.c.connect();
  if (S.hello.test && S.hello.test.code_out) Bridge.fire("test.code_write", { code: acct.id });
}

async function hubInit() {
  const url = PLHub.data.hubUrl(), acct = PLHub.data.account();
  A.account = acct;
  if (A.config && A.config.hub && !url) PLHub.data.setHubUrl(A.config.hub);
  renderAccount();
  if (!url || !acct) { A.online = false; setNet("offline", "بدون حساب"); return; }
  $("#server-state").textContent = url;
  const ice = await PLHub.ice(url);
  A.ice = ice; RtcLink.iceServers = ice;
  const hasTurn = ice.some((x) => (Array.isArray(x.urls) ? x.urls : [x.urls]).some((u) => /^turns?:/.test(u)));
  setText("#turn-state", hasTurn ? "STUN + TURN جاهز للشبكات الصعبة" : "STUN فقط — قد يفشل الاتصال خلف شبكة صارمة");
  $("#turn-badge").textContent = hasTurn ? "محسّن" : "أساسي";
  $("#turn-badge").className = "badge" + (hasTurn ? "" : " off");
  connectHub();
}

// ---------------------------------------------------------------- calls
function dial(id, video = false) {
  if (!H.c || !H.c.ready) { if (!PLHub.data.account()) openOnboarding(); else toast("غير متصل بالخادم، انتظر لحظة", 3500, "err"); return; }
  if (S.sig && S.hubCall && S.sig.peerUp) return toast("أنت في مكالمة الآن، أنهها أولاً");
  if (S.sig) leaveCurrent();
  S.pendingVideo = !!video;
  if (!H.c.call(id)) toast("تعذّر إرسال طلب المكالمة", 3500, "err");
  else { S.cameFrom = "calls"; toast(video ? "جارٍ الاتصال… فيديو" : "جارٍ الاتصال…", 2500); }
}
function startHubSession(m, role) {
  if (S.sig) endSession(true);
  const out = role === "host";
  S.cameFrom = "calls";
  S.callCtx = { id: m.call, peer: out ? m.to : m.from, dir: out ? "out" : "in", accepted: !out, startedAt: 0 };
  S.hubCall = true; S.sessionStart = Date.now(); S.sessionTx = new Set();
  PLHub.data.addLog({ dir: S.callCtx.dir, id: S.callCtx.peer, name: m.name, call: m.call });
  const peerName = PLHub.data.nameOf(S.callCtx.peer) || m.name || PLHub.fmt(S.callCtx.peer);
  renderCallUi(peerName, S.callCtx.peer);
  if (out) {
    S.role = "host"; document.body.dataset.role = "host"; setCallMode(true);
    S.sig = new Signal(H.c.signalUrl, "host", m.secret, m.session);
    wireSignal(); S.sig.connect();
    setText("#session-peer", peerName); setText("#session-sub", "مكالمة صادرة");
    show("session");
  } else {
    openController(H.c.signalUrl, m.session, m.secret, "calls");
    setCallMode(true);
    setText("#session-peer", peerName); setText("#session-sub", "مكالمة واردة");
  }
  renderContacts(); renderLog();
}
function renderCallUi(name, id) {
  paintAvatar($("#call-avatar"), name, id);
  setText("#call-name", name); setText("#call-num", PLHub.fmt(id));
  setText("#call-state", "جارٍ الاتصال…"); setText("#call-timer", "00:00");
}
function setCallMode(on) {
  S.callMode = on;
  if (on) document.body.dataset.call = "1"; else delete document.body.dataset.call;
  $("#call-hud").hidden = !on;
  if (on) {
    S.allowControl = false;
    if ($("#host-allow-control")) { $("#host-allow-control").checked = false; $("#host-allow-control").closest(".switch").hidden = true; }
    setText("#stage-msg", "");
    clearInterval(S.callTimer);
    const tick = () => {
      const elapsed = S.callCtx && S.callCtx.startedAt ? (Date.now() - S.callCtx.startedAt) / 1000 : 0;
      setText("#call-timer", fmtDuration(elapsed));
      const st = S.rtc && S.rtc.connected;
      setText("#call-state", st ? (S.rtc.stats && /relay/.test(S.rtc.stats.path || "") ? "متصل · عبر وسيط" : "متصل · مباشر") : "جارٍ الاتصال…");
    };
    tick(); S.callTimer = setInterval(tick, 1000);
  } else {
    clearInterval(S.callTimer);
    if ($("#host-allow-control")) $("#host-allow-control").closest(".switch").hidden = false;
  }
  updateCallButtons();
}
function updateCallButtons() {
  const v = $("#call-voice"), vid = $("#call-video");
  if (v) { v.classList.toggle("on", S.mic); setIcon(v, S.mic ? "mic-off" : "mic"); v.querySelector("span").textContent = S.mic ? "كتم الصوت" : "صوت"; }
  if (vid) { vid.classList.toggle("on", S.cam); setIcon(vid, S.cam ? "cam-off" : "cam"); vid.querySelector("span").textContent = S.cam ? "إيقاف الكاميرا" : "فيديو"; }
  if ($("#c-mic")) { $("#c-mic").classList.toggle("on", S.mic); setIcon($("#c-mic"), S.mic ? "mic-off" : "mic"); $("#c-mic").querySelector("span").textContent = S.mic ? "كتم" : "صوت"; }
  if ($("#c-cam")) { $("#c-cam").classList.toggle("on", S.cam); setIcon($("#c-cam"), S.cam ? "cam-off" : "cam"); $("#c-cam").querySelector("span").textContent = S.cam ? "إيقاف" : "كاميرا"; }
  if ($("#c-screen")) { $("#c-screen").classList.toggle("on", !S.callMode); setIcon($("#c-screen"), S.callMode ? "screen" : "screen-off"); $("#c-screen").querySelector("span").textContent = S.callMode ? "شاشة" : "إيقاف"; }
}
async function reattachCallMedia() {
  const mic = S.mic, cam = S.cam; S.mic = S.cam = false;
  if (mic) await toggleVoice(); if (cam) await toggleVideo();
  if (S.pendingVideo) { S.pendingVideo = false; if (S.rtc && S.rtc.connected && !S.cam) toggleVideo(); }
}
async function toggleVoice() {
  if (!S.rtc) return toast("انتظر حتى يكتمل الاتصال", 2500);
  try {
    if (!S.mic) {
      const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      await S.rtc.addMedia("mic", st); S.mic = true;
    } else { await S.rtc.removeMedia("mic"); S.mic = false; }
    sendToPeer({ k: "call", what: "voice", on: S.mic });
  } catch (e) { toast("تعذّر تشغيل الميكروفون: " + e.message, 5000, "err"); }
  updateCallButtons();
}
async function toggleVideo() {
  if (!S.rtc) return toast("انتظر حتى يكتمل الاتصال", 2500);
  try {
    if (!S.cam) {
      const st = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
      await S.rtc.addMedia("camera", st); S.cam = true;
      const v = $("#cam-local"); v.srcObject = st; v.hidden = false;
    } else { await S.rtc.removeMedia("camera"); S.cam = false; $("#cam-local").hidden = true; }
    sendToPeer({ k: "call", what: "video", on: S.cam });
  } catch (e) { toast("تعذّر تشغيل الكاميرا: " + e.message, 5000, "err"); }
  updateCallButtons();
}
async function leaveCurrent() {
  if (S.hubCall) hangup();
  else if (S.role === "host" && S.shareInfo && S.shareInfo.state !== "off") await stopShare();
  else if (S.sig) endSession();
}

// ---------------------------------------------------------------- incoming
function onIncoming(m) {
  if (S.hubCall || H.incoming) { H.c.reject(m.call); return; }
  const known = PLHub.data.isContact(m.from);
  if (PLHub.data.blocked().includes(PLHub.norm(m.from)) || (!PLHub.data.prefs().allowUnknown && !known)) {
    PLHub.data.addLog({ dir: "missed", id: m.from, name: m.name });
    H.c.reject(m.call); toast("رُفضت مكالمة من رقم غير محفوظ", 3500); renderLog(); return;
  }
  H.incoming = m;
  const name = PLHub.data.nameOf(m.from) || m.name || PLHub.fmt(m.from);
  paintAvatar($("#inc-avatar"), name, m.from); setText("#inc-who", name);
  setText("#inc-num", PLHub.fmt(m.from) + (known ? "" : " · غير محفوظ"));
  $("#incoming").hidden = false; $("#nav-calls-dot").hidden = false; startRing();
  if (!PLHub.data.prefs().ring) playNotify();
  if (S.hello.test && S.hello.test.auto_accept) setTimeout(acceptIncoming, 500);
}
function startClassicRing() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const gain = ctx.createGain(); gain.gain.value = 0.035; gain.connect(ctx.destination);
    const osc = ctx.createOscillator(); osc.type = "sine"; osc.frequency.value = 620; osc.connect(gain); osc.start();
    let on = true;
    const a = setInterval(() => { osc.frequency.value = on ? 620 : 820; on = !on; }, 420);
    H.ring = { ctx, osc, a };
  } catch (e) { /* audio may be blocked until the first click */ }
}
let notifyAudio = null, notifyAt = 0;
function playNotify(force = false) {
  const p = PLHub.data.prefs();
  if (!p.notify || p.notifytone === "silent") return;
  const now = Date.now();
  if (!force && now - notifyAt < 1100) return;
  notifyAt = now;
  const src = p.notifytone === "gentle" ? "/ui/notify_gentle.mp3" : "/ui/notify_persistlink.mp3";
  try {
    if (notifyAudio) { notifyAudio.pause(); notifyAudio.currentTime = 0; }
    notifyAudio = new Audio(src); notifyAudio.volume = 0.9;
    const play = notifyAudio.play();
    if (play && play.catch) play.catch(() => {});
    setTimeout(() => { try { if (notifyAudio) { notifyAudio.pause(); notifyAudio.currentTime = 0; } } catch (e) {} }, 4500);
  } catch (e) { /* silent on old engines */ }
}
let previewAudio = null;
function stopPreview() { if (previewAudio) { try { previewAudio.pause(); previewAudio.currentTime = 0; } catch (e) {} previewAudio = null; } }
function previewRingtone() {
  stopPreview();
  const tone = $("#set-ringtone").value || "persistlink";
  if (tone === "classic") return toast("النغمة الكلاسيكية تعمل عند المكالمة", 3000);
  const src = tone === "reach" ? "/ui/ring_reach.mp3" : "/ui/ring_persistlink.mp3";
  try {
    previewAudio = new Audio(src); previewAudio.volume = 0.85;
    previewAudio.play().catch(() => toast("تعذّر تشغيل المعاينة", 3000, "err"));
    setTimeout(stopPreview, 6500);
  } catch (e) { toast("تعذّر تشغيل المعاينة", 3000, "err"); }
}
function startRing() {
  stopPreview();
  if (H.ring || !PLHub.data.prefs().ring) return;
  const tone = PLHub.data.prefs().ringtone || "persistlink";
  if (tone === "classic") return startClassicRing();
  const src = tone === "reach" ? "/ui/ring_reach.mp3" : "/ui/ring_persistlink.mp3";
  try {
    const audio = new Audio(src);
    audio.loop = true; audio.volume = 0.85;
    H.ring = { audio };
    const p = audio.play();
    if (p && p.catch) p.catch(() => { H.ring = null; startClassicRing(); });
  } catch (e) { H.ring = null; startClassicRing(); }
}
function stopRing() {
  const r = H.ring; if (!r) return;
  try { clearInterval(r.a); if (r.osc) r.osc.stop(); if (r.ctx) r.ctx.close(); } catch (e) {}
  try { if (r.audio) { r.audio.pause(); r.audio.currentTime = 0; } } catch (e) {}
  H.ring = null;
}
async function acceptIncoming() {
  const m = H.incoming; if (!m) return;
  H.incoming = null; $("#incoming").hidden = true; $("#nav-calls-dot").hidden = true; stopRing();
  if (S.sig) await leaveCurrent();
  H.c.accept(m.call); startHubSession(m, "controller");
}
function rejectIncoming() {
  const m = H.incoming; if (!m) return;
  H.incoming = null; $("#incoming").hidden = true; stopRing(); H.c.reject(m.call);
  PLHub.data.addLog({ dir: "missed", id: m.from, name: m.name }); renderLog();
}
function onCallState(m) {
  if (m.state === "accepted") {
    if (S.callCtx && S.callCtx.id === m.call) {
      S.callCtx.accepted = true;
      if (!S.callCtx.startedAt) S.callCtx.startedAt = Date.now();
      PLHub.data.patchLog(m.call, { accepted: true }); renderLog();
    }
    return;
  }
  const words = { unknown: "هذا الرقم غير موجود", offline: "غير متصل الآن", busy: "مشغول في مكالمة", limited: "محاولات كثيرة، انتظر قليلاً", rejected: "رفض المكالمة", missed: "لم يرد", cancelled: "أُلغيت المكالمة", ended: "انتهت المكالمة" };
  if (!m.call && words[m.state]) return toast(words[m.state]);
  if (H.incoming && H.incoming.call === m.call) {
    PLHub.data.addLog({ dir: "missed", id: H.incoming.from, name: H.incoming.name });
    H.incoming = null; $("#incoming").hidden = true; stopRing(); renderLog();
  }
  if (S.callCtx && S.callCtx.id === m.call) {
    if (m.state === "missed") playNotify();
    toast(words[m.state] || "انتهت المكالمة"); endSession();
  }
}
// Panic: one press ends every call, share, tunnel and temporary link; nothing is saved or summarised.
async function panic() {
  S.sessionStart = 0; S.sessionTx = new Set();   // no end-of-session summary
  const c = S.callCtx;
  try { if (c && H.c) (c.accepted ? H.c.end(c.id) : H.c.cancel(c.id)); } catch (e) {}
  try { if (H.incoming && H.c) H.c.reject(H.incoming.call); } catch (e) {}
  H.incoming = null;
  try { if (S.sig) S.sig.send({ k: "bye" }, true); } catch (e) {}
  try { if (typeof revokeSupportLinks === "function") await revokeSupportLinks(); } catch (e) {}
  try { await Bridge.req("panic"); } catch (e) {}
  chatReset(true);   // the live chat is wiped and this session's conversation is not archived
  endSession(true); show("calls");
  toast("تم إنهاء كل الاتصالات والمشاركة", 4000);
}
function hangup() {
  const c = S.callCtx;
  if (c && H.c) (c.accepted ? H.c.end(c.id) : H.c.cancel(c.id));
  endSession();
}

// ---------------------------------------------------------------- signaling & WebRTC
function sendToPeer(payload) {
  if (S.rtc && S.rtc.send("ft", payload)) return;
  if (S.hubCall && String(payload.k).startsWith("ft-")) return; // never relay people's files through the hub
  if (S.sig) S.sig.send(payload, true);
}
function sendInput(p) { if (S.rtc && S.rtc.send("ctl", p)) return; if (S.sig) S.sig.send(p, false); }
function routePeer(m, ch) {
  if (!m || typeof m.k !== "string") return;
  const k = m.k;
  if (k === "chat") return chatReceive(m, ch);
  if (k === "rtc" || k === "rtc-meta") return onRtcSignal(m);
  if (k === "rtc-kick") { if (S.role === "host") ensureHostRtc(); return; }
  if (k === "profile") { if (S.role === "host") { S.profile = m; applyProfile(); } return; }
  if (k === "video") { if (S.role === "host" && S.screen) S.screen.getVideoTracks().forEach((t) => (t.enabled = !!m.on)); return; }
  if (k === "mode") { if (S.role === "controller") setCallMode(!!m.call); return; }
  if (k === "mouse" || k === "key" || k === "media" || k === "sys") {
    if (S.role !== "host" || S.callMode) return;
    S.inputCount++; if (S.allowControl) Bridge.fire("input", { payload: m }); return;
  }
  if (k === "ft-offer") playNotify();
  if (k.startsWith("ft-") && S.hubCall) {
    if (k === "ft-list" || k === "ft-get" || k === "ft-files") return;
    if (k === "ft-offer" && !hubAcceptFile(m)) return;
    return Bridge.fire("ft", { role: S.role, payload: m });
  }
  if (k.startsWith("ft-")) {
    if (S.role === "controller" && k === "ft-files") return showRemoteFiles(m.files);
    if (S.role === "controller" && k === "ft-offer" && !acceptDownload(m)) return;
    if (S.role === "host" && !S.allowFiles) return;
    return Bridge.fire("ft", { role: S.role, payload: m });
  }
  if (k === "frame" && S.role === "controller") return drawFallback(m);
  if (k === "call") return toast(m.on ? (m.what === "video" ? "الطرف الآخر شغّل الكاميرا" : "الطرف الآخر شغّل الميكروفون") : "الطرف الآخر أوقف الميكروفون");
  if (k === "bye" && S.role === "controller") { toast("أنهى الطرف الآخر الجلسة"); endSession(); }
}
Bridge.on("peer-send", (e) => { if (e.role === S.role) sendToPeer(e.payload); });
Bridge.on("frame", (e) => { if (S.role === "host" && S.sig && !S.callMode) S.sig.send({ k: "frame", w: e.w, h: e.h, jpg: e.jpg }, false); });
function wireSignal() {
  S.sig.on("state", (st, d) => {
    setText("#session-sub", { connected: "متصل بالخادم", resumed: "استؤنفت الجلسة", reconnecting: `إعادة المحاولة خلال ${Math.round((d || 0) / 1000)} ث`, closed: "مغلق" }[st] || st);
    setStatus({ connected: "متصل بالخادم", resumed: "استؤنفت الجلسة", reconnecting: `انقطع الاتصال، إعادة المحاولة (${Math.round((d || 0) / 1000)} ث)`, closed: "مغلق" }[st] || st);
  });
  S.sig.on("error", (r) => { setStatus("خطأ: " + r); const msg = /secret|session/.test(r) ? "الرمز غير صحيح أو انتهت الجلسة" : r; setText("#connect-msg", msg); if ($("#connect-msg")) $("#connect-msg").className = "msg err"; });
  S.sig.on("peer", (up, fresh) => { if (up) mark("peer_up"); S.role === "host" ? hostPeer(up, fresh) : ctlPeer(up); });
  S.sig.on("welcome", () => mark("welcome"));
  S.sig.on("data", (p) => routePeer(p));
}
function setStatus(t) { S.statusText = t; renderStat(); }
function makeRtc(remoteGen) {
  const link = new RtcLink({
    role: S.role, signal: S.sig, remoteGen,
    onMessage: (m, ch) => routePeer(m, ch), onTrack: onRemoteTrack,
    onState: (connected) => {
      if (connected) {
        mark("ice_connected"); stopFallback(); renderStat();
        if (S.role === "host") setTimeout(applyProfile, 600);
        if (S.callCtx && !S.callCtx.startedAt) { S.callCtx.startedAt = Date.now(); }
        if (S.callMode && S.pendingVideo) { S.pendingVideo = false; if (!S.cam) toggleVideo(); }
        updateCallButtons();
      } else if (S.role === "host" && S.sig && S.sig.peerUp) armFallback();
      if (!connected && S.sig && S.sig.peerUp && Date.now() - S.netWarned > 9000) {
        S.netWarned = Date.now();
        setStatus("الاتصال ضعيف، جارٍ إعادة المحاولة تلقائياً…");
        toast("الاتصال ضعيف، جرّب الاقتراب من الراوتر أو شبكة أخرى", 4200);
      }
    },
  });
  if (S.role === "host") link.onStats = adaptTick;
  return link;
}
// Adaptive quality (host, screen only): getStats -> PLQuality level -> bitrate / resolution / frame rate.
S.q = PLQuality.init();
function adaptTick(s) {
  if (!S.rtc || !S.rtc.local.screen || S.callMode) return;
  if (s.outFrames == null) return;                      // not sending a picture yet
  S.q = PLQuality.step(S.q, s);
  paintQuality();
  if (S.q.changed) applyProfile();
}
function paintQuality() {
  const b = $("#qual"); if (!b) return;
  const L = PLQuality.LEVELS[S.q.level];
  b.hidden = false; b.dataset.level = L.id; b.textContent = "الجودة: " + L.name;
}
function onRtcSignal(m) {
  if (S.role === "host") { if (S.rtc && m.to === S.rtc.gen) S.rtc.handle(m); return; }
  if (!m.gen) return;
  mark("first_rtc_msg");
  if (!S.rtc || S.rtc.remoteGen !== m.gen) {
    if (S.rtc) S.rtc.close();
    S.rtc = makeRtc(m.gen);
    if (S.mic || S.cam) reattachCallMedia();
  }
  S.rtc.handle(m);
}
async function ensureHostRtc(fresh) {
  if (S.rtc && S.rtc.pc.signalingState !== "closed") {
    if (S.rtc.connected && !fresh) {
      if (!S.callMode && !S.rtc.local.screen) {
        try {
          if (!S.screen || !S.screen.active) S.screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
          await S.rtc.addScreen(S.screen); applyProfile();
        } catch (e) { toast("تعذّر التقاط الشاشة: " + e.message, 5000, "err"); }
      }
      return;
    }
    S.rtc.close(S.screen); S.rtc = null;
  }
  S.rtc = makeRtc();
  if (S.callMode) { if (S.mic || S.cam) reattachCallMedia(); return; }
  try {
    if (!S.screen || !S.screen.active) S.screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    await S.rtc.addScreen(S.screen); applyProfile();
  } catch (e) { toast("تعذّر التقاط الشاشة: " + e.message, 5000, "err"); }
  if (S.mic || S.cam) reattachCallMedia();
}
async function applyProfile() {
  const l = S.rtc && S.rtc.local.screen; if (!l) return;
  const p = S.profile || {};
  const h = (S.screen && S.screen.getVideoTracks()[0] && S.screen.getVideoTracks()[0].getSettings().height) || 1080;
  for (const s of l.senders) {
    try {
      const prm = s.getParameters();
      if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
      const L = PLQuality.LEVELS[S.q.level];
      prm.encodings[0].maxBitrate = Math.min(p.kbps || 8000, L.kbps) * 1000;
      prm.encodings[0].scaleResolutionDownBy = Math.max(L.scale, h / (p.maxH || h));
      prm.encodings[0].maxFramerate = L.fps;
      await s.setParameters(prm);
    } catch (e) { /* the browser may refuse a field; defaults stay */ }
  }
}
function closeRtc() {
  if (S.rtc) { S.rtc.close(); S.rtc = null; }
  if (S.screen) { S.screen.getTracks().forEach((t) => t.stop()); S.screen = null; }
  S.mic = S.cam = false; updateCallButtons();
  $("#cam-local").hidden = $("#cam-remote").hidden = true;
}
function mark(n) { if (S.t0 && S.marks && !(n in S.marks)) S.marks[n] = Math.round(performance.now() - S.t0); }
function onRemoteTrack({ track, stream, kind }) {
  mark("track_" + kind);
  if (!S.remoteKinds.includes(kind)) S.remoteKinds.push(kind);
  if (kind === "screen") { $("#screen").srcObject = stream; showVideo(true); $("#screen").onplaying = () => mark("video_playing"); }
  else if (track.kind === "audio") { $("#audio-remote").srcObject = stream; meterAudio(stream); }
  else if (kind === "camera") {
    const v = $("#cam-remote"); v.srcObject = stream; v.hidden = false;
    track.onended = track.onmute = () => (v.hidden = true);
    track.onunmute = () => (v.hidden = false);
  }
}
function meterAudio(stream) {
  try {
    const ctx = new AudioContext(), an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize); S.rmsMax = 0;
    setInterval(() => { an.getFloatTimeDomainData(buf); let e = 0; for (const x of buf) e += x * x; S.rmsMax = Math.max(S.rmsMax, Math.sqrt(e / buf.length)); }, 100);
  } catch (e) { /* optional */ }
}
function armFallback() {
  clearTimeout(S.fallbackTimer); if (S.callMode) return;
  S.fallbackTimer = setTimeout(() => {
    if (S.role === "host" && S.sig && S.sig.peerUp && !(S.rtc && S.rtc.connected)) {
      S.usingFallback = true; Bridge.fire("fallback.start", { fps: 8 }); renderStat();
    }
  }, 8000);
}
function stopFallback() {
  clearTimeout(S.fallbackTimer);
  if (S.usingFallback && S.role === "host") Bridge.fire("fallback.stop");
  S.usingFallback = false;
}
let drawing = false;
function drawFallback(f) {
  if (S.rtc && S.rtc.connected && $("#screen").srcObject) return;
  if (drawing) return; drawing = true; S.usingFallback = true;
  const img = new Image();
  img.onload = () => { const c = $("#fallback"); c.width = f.w; c.height = f.h; c.getContext("2d").drawImage(img, 0, 0); drawing = false; showVideo(false); };
  img.onerror = () => (drawing = false);
  img.src = "data:image/jpeg;base64," + f.jpg;
}
function showVideo(video) { $("#screen").hidden = !video; $("#fallback").hidden = video; setText("#stage-msg", ""); if (video) S.usingFallback = false; }
async function toggleScreen() {
  if (S.role !== "host") return;
  const toCall = !S.callMode;
  try {
    await Bridge.req("share.call", { call: toCall });
    setCallMode(toCall);
    if (toCall) {
      if (S.rtc) await S.rtc.removeMedia("screen");
      if (S.screen) { S.screen.getTracks().forEach((t) => t.stop()); S.screen = null; }
      stopFallback();
    } else {
      S.allowControl = false; if ($("#host-allow-control")) $("#host-allow-control").checked = false;
      if (S.rtc) await ensureHostRtc(false);
    }
    sendToPeer({ k: "mode", call: toCall });
  } catch (e) { toast("تعذّر تغيير مشاركة الشاشة: " + e.message, 5000, "err"); }
}

// ---------------------------------------------------------------- host/support
async function startShare(call) {
  $("#share-start").disabled = $("#call-start").disabled = true;
  S.cameFrom = "support";
  S.sessionStart = Date.now(); S.sessionTx = new Set();
  try { setCallMode(call === true); onShare(await Bridge.req("share.start", { call: call === true })); }
  catch (e) { toast("تعذّر بدء المشاركة: " + e.message, 6000, "err"); }
  $("#share-start").disabled = $("#call-start").disabled = false;
}
Bridge.on("share", onShare);
function onShare(info) {
  S.shareInfo = info;
  if (info.state === "off") {
    if (S.role === "host") endSession(true);
    $("#share-box").hidden = true; $("#share-start").hidden = $("#call-start").hidden = false;
    return;
  }
  $("#share-box").hidden = false; $("#share-start").hidden = $("#call-start").hidden = true;
  if (info.call !== S.callMode) setCallMode(!!info.call);
  const ready = info.public || info.mode === "local" || (info.mode === "internet" && info.lan);
  setText("#share-state", info.error ? info.error : ready ? "جاهز، بانتظار من يتصل" : "جارٍ تجهيز الوصول عبر الإنترنت…");
  const waiting = !info.error && !info.public && info.mode === "internet";
  $("#share-wait").hidden = !waiting;
  if (waiting) {
    S.waitSince = S.waitSince || Date.now();
    clearInterval(S.waitTimer);
    S.waitTimer = setInterval(() => setText("#share-wait", `رمز الإنترنت يتجهّز (${Math.round((Date.now() - S.waitSince) / 1000)} ث)…`), 500);
  } else { clearInterval(S.waitTimer); S.waitSince = null; }
  if (!S.sig) {
    S.role = "host"; document.body.dataset.role = "host";
    S.sig = new Signal(info.local, "host", info.secret);
    wireSignal(); S.sig.on("welcome", updateCode); S.sig.connect();
    $("#host-panel").hidden = false;
    setText("#host-banner", info.call ? "مكالمة فقط: لا شاشة ولا تحكم" : "لا يوجد متصل حالياً");
    setText("#stage-msg", info.call ? "مكالمة فقط: لا تُعرض شاشتك ولا يمكن التحكم بجهازك" : "شاشتك تُعرض للطرف الآخر عند اتصاله");
    $("#host-allow-control").closest(".switch").hidden = S.callMode;
  }
  updateCode();
}
async function updateCode() {
  const i = S.shareInfo;
  if (!i || !S.sig || !S.sig.sessionId) return;
  if (i.lan) {
    const lanCode = Code.make(i.lan, S.sig.sessionId, i.secret);
    if (lanCode !== S.lanCode) {
      S.lanCode = lanCode;
      $("#share-code-lan").value = lanCode; $("#share-lan-wrap").hidden = false;
      $("#share-qr-lan").innerHTML = await Bridge.req("qr", { text: lanCode });
      if (S.hello.test.code_out_lan) Bridge.fire("test.code_write_lan", { code: lanCode });
    }
  } else $("#share-lan-wrap").hidden = true;
  setText("#share-label", "رمز الإنترنت");
  const url = i.public || (i.mode === "local" ? i.local : null);
  if (!url) { $("#share-code-wrap").hidden = true; return; }
  const code = Code.make(url, S.sig.sessionId, i.secret);
  if (code === S.code) return;
  S.code = code;
  $("#share-code").value = code; $("#share-code-wrap").hidden = false;
  $("#share-qr").innerHTML = await Bridge.req("qr", { text: code });
  if (S.hello.test.code_out) Bridge.fire("test.code_write", { code });
}
async function hostPeer(up, fresh) {
  const b = $("#host-banner");
  if (up) {
    clearTimeout(S.standbyTimer);
    if (!S.sessionStart) S.sessionStart = Date.now();
    if (b) { b.textContent = "جهاز متصل بك الآن"; b.classList.add("live"); }
    if (fresh) S.profile = null;
    if (S.cameFrom === "support") { show("session"); setText("#session-sub", S.callMode ? "مكالمة" : "مشاركة شاشة"); }
    sendToPeer({ k: "mode", call: S.callMode });
    await ensureHostRtc(fresh); armFallback();
    Bridge.fire("ft.resume", { role: "host" });
  } else {
    if (b) { b.textContent = "انقطع المتصل، الجلسة محفوظة بانتظار عودته"; b.classList.remove("live"); }
    Bridge.fire("input.release"); stopFallback();
    S.standbyTimer = setTimeout(closeRtc, 60000);
  }
}
async function stopShare() {
  revokeSupportLinks();
  if (S.sig) S.sig.send({ k: "bye" }, true);
  await new Promise((r) => setTimeout(r, 150));
  if (S.sig) S.sig.close();
  S.cameFrom = "support";
  await Bridge.req("share.stop");
  endSession(true); show("support");
}

// ---------------------------------------------------------------- controller/support
function connect(code) {
  let j;
  try { j = Code.parse(code); } catch (e) { setText("#connect-msg", "هذا ليس رمز اتصال صحيح"); $("#connect-msg").className = "msg err"; return; }
  if (S.role === "host") {
    setText("#connect-msg", S.sig && S.sig.sessionId === j.s ? "هذا رمز جهازك أنت. افتح التطبيق على جهاز آخر." : "أنت تشارك جهازك الآن. أوقف المشاركة أولاً.");
    $("#connect-msg").className = "msg err"; return;
  }
  try { localStorage.setItem("pl_last", JSON.stringify({ code: String(code).trim(), at: Date.now() })); } catch (e) {}
  S.cameFrom = "support";
  openController(j.u, j.s, j.k, "support");
  renderRecentDevice();
}
function openController(url, sessionId, secret, from = "support") {
  if (S.sig) endSession(true);
  S.role = "controller"; document.body.dataset.role = "controller"; S.cameFrom = from;
  S.t0 = performance.now(); S.marks = {}; S.sessionStart = Date.now(); S.sessionTx = new Set();
  S.sig = new Signal(url, "controller", secret, sessionId);
  wireSignal(); S.sig.connect();
  show("session"); setText("#session-peer", "جلسة دعم"); setText("#session-sub", "جارٍ الاتصال…");
  setText("#stage-msg", "جارٍ الاتصال...");
  $("#host-panel").hidden = true;
  const sig = S.sig;
  setTimeout(() => {
    if (S.sig !== sig || S.callMode || ($("#screen").srcObject && !$("#screen").hidden) || !$("#fallback").hidden) return;
    setText("#stage-msg", !sig.welcomed ? "تعذّر الوصول إلى الخادم. تأكد من الإنترنت ومن صحة الرمز."
      : !sig.peerUp ? "الجهاز البعيد غير متصل. تأكد أن المشاركة تعمل هناك وأن الرمز لم ينتهِ."
      : "اتصلنا بالجهاز ولم تصل الصورة بعد، انتظر قليلاً أو أعد الاتصال.");
  }, 15000);
}
function ctlPeer(up) {
  if (up) {
    setStatus("الجهاز البعيد متصل");
    setText("#session-sub", "متصل بالجهاز");
    Bridge.fire("ft.resume", { role: "controller" });
    if (S.rtc && !S.rtc.connected) sendToPeer({ k: "rtc-kick" });
  } else { setStatus("الجهاز البعيد غير متصل، بانتظار عودته"); setText("#session-sub", "بانتظار عودة الجهاز…"); }
}
function endSession(keepView) {
  S.q = PLQuality.init(); if ($("#qual")) $("#qual").hidden = true;
  const ctx = S.callCtx;
  if (ctx && ctx.accepted && ctx.startedAt) {
    const secs = Math.round((Date.now() - ctx.startedAt) / 1000);
    if (secs > 0) PLHub.data.patchLog(ctx.id, { duration: secs });
  }
  const summary = (() => {
    if (!S.sessionStart) return null;
    const secs = Math.round((Date.now() - S.sessionStart) / 1000);
    const files = [...S.sessionTx].map((k) => transfers[k]).filter(Boolean);
    const bytes = files.reduce((a, t) => a + (Number(t.size) || 0), 0);
    return { kind: S.hubCall ? "call" : "support", secs, files: files.length, bytes,
      peer: S.callCtx ? (PLHub.data.nameOf(S.callCtx.peer) || PLHub.fmt(S.callCtx.peer)) : null,
      relay: !!(S.rtc && S.rtc.stats && /relay/.test(S.rtc.stats.path || "")), chatId: S.chatId };
  })();
  if (summary && summary.chatId) chatStore.setStats(summary.chatId, { kind: summary.kind, secs: summary.secs, files: summary.files, bytes: summary.bytes, relay: summary.relay });
  closeRtc(); stopFallback(); stopRing(); clearInterval(S.callTimer);
  S.sessionStart = 0; S.sessionTx = new Set(); chatReset(false);
  if (S.sig) { S.sig.close(); S.sig = null; }
  S.role = null; S.code = null; S.callCtx = null; S.hubCall = false; S.callMode = false;
  S.pendingVideo = false; S.pendingScreen = false;
  document.body.removeAttribute("data-call"); document.body.removeAttribute("data-role");
  $("#call-hud").hidden = true; $("#incoming").hidden = true; $("#nav-calls-dot").hidden = true;
  $("#screen").srcObject = null; $("#cam-remote").srcObject = null; $("#cam-local").srcObject = null;
  $("#remote-files").hidden = false; $("#remote-files").textContent = ""; $("#transfers").textContent = "";
  $("#host-panel").hidden = true; $("#toolbar").style.display = "";
  if ($("#host-allow-control")) $("#host-allow-control").closest(".switch").hidden = false;
  updateCallButtons(); renderLog();
  if (!keepView) show(S.cameFrom || "calls");
  if (summary && summary.secs >= 2 && !(S.hello.test && Object.keys(S.hello.test).length)) {
    setTimeout(() => showSessionSummary(summary), 300);
  }
}
function showRemoteFiles(files) {
  const box = $("#remote-files"); box.hidden = false; box.textContent = files.length ? "" : "مجلد المشاركة فارغ";
  toggleSessionSide(true);
  for (const f of files) {
    const b = el("button", "btn ghost sm", `${f.name} (${fmtBytes(f.size)})`);
    b.style.justifyContent = "flex-start";
    b.onclick = () => { S.wanted.add(f.name); sendToPeer({ k: "ft-get", name: f.name }); toast("بدأ التنزيل"); };
    box.append(b);
  }
}
S.wanted = new Set(); S.okIds = new Set();
function acceptDownload(m) {
  if (S.okIds.has(m.id)) return true;
  if (S.wanted.has(m.name)) { S.okIds.add(m.id); return true; }
  sendToPeer({ k: "ft-reject", id: m.id, reason: "not requested" });
  toast("رُفض ملف لم تطلبه: " + m.name, 5000, "err"); return false;
}
function hubAcceptFile(m) {
  if (S.okIds.has(m.id)) return true;
  const who = (S.callCtx && (PLHub.data.nameOf(S.callCtx.peer) || PLHub.fmt(S.callCtx.peer))) || "الطرف الآخر";
  if ((S.hello.test && S.hello.test.auto_accept) || confirm(`${who} يريد إرسال ملف: ${m.name} (${fmtBytes(m.size)}). هل تقبله؟`)) { S.okIds.add(m.id); return true; }
  sendToPeer({ k: "ft-reject", id: m.id, reason: "declined" }); return false;
}

// input capture
function contentPoint(elx, e) {
  const r = elx.getBoundingClientRect();
  const iw = elx.videoWidth || elx.width, ih = elx.videoHeight || elx.height;
  if (!iw || !ih) return null;
  const s = Math.min(r.width / iw, r.height / ih), w = iw * s, h = ih * s;
  const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
  return x < 0 || y < 0 || x > 1 || y > 1 ? null : { x, y };
}
let lastMove = 0;
for (const node of [$("#screen"), $("#fallback")]) {
  node.addEventListener("mousemove", (e) => {
    if (S.role !== "controller") return;
    const n = performance.now(); if (n - lastMove < 16) return; lastMove = n;
    const p = contentPoint(node, e); if (p) sendInput({ k: "mouse", type: "move", ...p });
  });
  node.addEventListener("mousedown", (e) => { if (S.role !== "controller") return; node.focus(); const p = contentPoint(node, e); if (p) sendInput({ k: "mouse", type: "down", button: e.button, ...p }); e.preventDefault(); });
  node.addEventListener("mouseup", (e) => { if (S.role !== "controller") return; const p = contentPoint(node, e); if (p) sendInput({ k: "mouse", type: "up", button: e.button, ...p }); });
  node.addEventListener("wheel", (e) => { if (S.role !== "controller") return; e.preventDefault(); sendInput({ k: "mouse", type: "wheel", dy: e.deltaY / 100, dx: e.deltaX / 100 }); }, { passive: false });
  node.addEventListener("contextmenu", (e) => e.preventDefault());
  node.addEventListener("keydown", (e) => { if (S.role !== "controller") return; e.preventDefault(); sendInput({ k: "key", key: e.key, down: true, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, altgr: e.getModifierState("AltGraph") }); });
  node.addEventListener("keyup", (e) => { if (S.role !== "controller") return; e.preventDefault(); sendInput({ k: "key", key: e.key, down: false, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, altgr: e.getModifierState("AltGraph") }); });
}
async function goFullscreen() {
  try { await $("#stage").requestFullscreen(); } catch (e) {}
  try { await navigator.keyboard.lock(); } catch (e) {}
  (($("#screen").hidden ? $("#fallback") : $("#screen"))).focus();
}

// ---------------------------------------------------------------- transfers & downloads
const transfers = {};
function transferEl(t) {
  const pct = t.size ? Math.floor((t.done / t.size) * 100) : 100;
  const d = el("div", "item transfer-item" + (t.state === "done" ? " done" : ""));
  const top = el("div", "row gap"); top.style.width = "100%";
  const nm = el("div", "name"); nm.textContent = t.name; nm.dir = "auto"; nm.dataset.arrow = t.dir === "in" ? "⬇" : "⬆";
  const pctEl = el("span", "muted small", t.state === "done" ? "اكتمل" : pct + "%");
  top.append(nm, pctEl); top.style.justifyContent = "space-between";
  const bar = el("div", "bar"); const fill = el("i"); fill.style.width = pct + "%"; bar.append(fill);
  const meta = el("div", "meta"); setMeta(meta, [`${fmtBytes(t.done)} / ${fmtBytes(t.size)}`, t.state.startsWith("failed") ? "فشل" : ""]);
  d.append(top, bar, meta);
  if (t.state === "done" && t.path) {
    const o = el("button", "btn ghost sm", "فتح المجلد");
    o.onclick = () => Bridge.req("open", { what: "file", path: t.path, folder: true }).catch((err) => toast(err.message));
    d.append(o);
  }
  return d;
}
function renderTransfers() {
  const list = Object.values(transfers).slice(-8);
  for (const sel of ["#transfers", "#transfers-page"]) {
    const box = $(sel); if (!box) continue; box.textContent = "";
    if (!list.length && sel === "#transfers-page") { box.append(el("div", "empty", "لا نقل ملفات بعد. ابدأ جلسة دعم أو مكالمة ثم أرسل ملفاً.")); continue; }
    for (const t of list) box.append(transferEl(t));
  }
}
Bridge.on("ft-progress", (e) => {
  transfers[e.role + e.id] = e;
  if (S.sessionStart && (e.state === "active" || e.state === "done")) S.sessionTx.add(e.role + e.id);
  if (e.state === "done" && e.dir === "in") playNotify();
  renderTransfers();
});
Bridge.on("dropped", (e) => {
  if (!S.role) { show("files"); return toast("ابدأ جلسة أولاً لإرسال الملفات"); }
  Bridge.req("ft.send_paths", { role: S.role, paths: e.paths }).catch((err) => toast(err.message));
});
Bridge.on("downloads", (e) => renderDownloads(e.items));
function renderDownloads(items) {
  S.downloads = items;
  const box = $("#dl-list"); if (!box) return;
  box.textContent = items.length ? "" : "لا توجد تحميلات بعد";
  const label = { queued: "في الانتظار", active: "يتم التحميل", paused: "متوقف مؤقتاً", done: "اكتمل", error: "خطأ" };
  for (const it of items) {
    const pct = it.size ? Math.floor((it.done / it.size) * 100) : 0;
    const d = el("div", "item dl-item" + (it.state === "done" ? " done" : ""));
    const top = el("div", "row gap"); top.style.width = "100%"; top.style.justifyContent = "space-between";
    const nm = el("div", "name"); nm.textContent = it.name || it.url; nm.dir = "auto";
    top.append(nm, el("span", "muted small", label[it.state] || it.state));
    const bar = el("div", "bar"); const fill = el("i"); fill.style.width = (it.state === "done" ? 100 : pct) + "%"; bar.append(fill);
    const meta = el("div", "meta" + (it.state === "error" ? " err" : ""));
    const parts = [`${fmtBytes(it.done)} / ${fmtBytes(it.size)}`];
    if (it.state === "active") parts.push(`${fmtBytes(it.speed)}/ث`, it.conns + " اتصال", it.eta != null ? "متبقٍ " + fmtDuration(it.eta) : "");
    if (it.error) parts.push(it.error); setMeta(meta, parts);
    const acts = el("div", "actions");
    const btn = (t, fn, cls = "ghost") => { const b = el("button", "btn " + cls + " sm", t); b.onclick = fn; acts.append(b); };
    if (it.state === "active" || it.state === "queued") btn("إيقاف", () => Bridge.req("dl.pause", { id: it.id }));
    if (it.state === "paused" || it.state === "error") btn("استئناف", () => Bridge.req("dl.resume", { id: it.id }));
    if (it.state === "done") { btn("فتح", () => Bridge.req("open", { what: "file", path: it.path }).catch((e) => toast(e.message))); btn("المجلد", () => Bridge.req("open", { what: "file", path: it.path, folder: true }).catch((e) => toast(e.message))); }
    if (it.state !== "done") btn("إلغاء", () => Bridge.req("dl.cancel", { id: it.id }), "danger");
    else btn("إزالة", () => Bridge.req("dl.remove", { id: it.id }));
    d.append(top, bar, meta, acts); box.append(d);
  }
}

// ---------------------------------------------------------------- status & safety
function showSessionSummary(s) { openChatThread(s.chatId, s); }
// ---------------------------------------------------------------- chat (peer to peer only, archived locally)
// Messages go over the WebRTC data channel and nowhere else: never through the signaling relay or the hub.
const chatStore = PLChat.store(localStorage);
let chatOut = PLChat.limiter(8, 10000), chatIn = PLChat.limiter(30, 10000);   // fresh limits per session (see chatReset)
S.chatId = null; S.chatUnread = 0;
function chatConv() {
  if (!S.chatId || !chatStore.get(S.chatId)) { S.chatSince = S.sessionStart || Date.now(); S.chatId = chatStore.create({
    peer: S.callCtx ? (PLHub.data.nameOf(S.callCtx.peer) || PLHub.fmt(S.callCtx.peer)) : (S.role === "host" ? "جهاز يتحكم بجهازك" : "جهاز بعيد"),
    peerId: S.callCtx ? S.callCtx.peer : "", kind: S.hubCall ? "call" : "support" }); }
  return S.chatId;
}
const chatClock = (t) => new Date(t).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" });
const CHAT_MARK = { sending: " …", sent: " ✓", delivered: " ✓✓", failed: " ✗ لم تُرسل · اضغط للإعادة" };
function chatBubble(m, convId) {
  const b = el("div", "bubble" + (m.me ? " me" : "") + (m.st === "failed" ? " failed" : ""), m.text);
  b.append(el("time", null, chatClock(m.at) + (m.me && m.st ? CHAT_MARK[m.st] || "" : "")));
  if (m.st === "failed" && m.mid && convId) b.onclick = () => PLM.retry(convId, m.mid);
  return b;
}
function chatFill(box, msgs, convId) {
  box.textContent = "";
  if (!msgs.length) box.append(el("div", "chat-empty", "لا رسائل بعد. اكتب أو اختر رداً سريعاً."));
  for (const m of msgs) box.append(chatBubble(m, convId));
  box.scrollTop = box.scrollHeight;
}
function chatBadges() {
  for (const id of ["#chat-badge", "#c-chat-badge"]) { const b = $(id); if (b) { b.hidden = !S.chatUnread; b.textContent = S.chatUnread > 9 ? "9+" : String(S.chatUnread); } }
}
function chatToggle(force) {
  const p = $("#chat-panel"); const on = force == null ? p.hidden : force;
  p.hidden = !on;
  if (on) { S.chatUnread = 0; chatBadges(); const c = S.chatId && chatStore.get(S.chatId); chatFill($("#chat-log"), c ? c.msgs : [], S.chatId); if (c) { chatStore.markRead(c.id); renderMsgBadge(); } $("#chat-input").focus(); }
}
function chatPush(me, text) {
  const open = !$("#chat-panel").hidden;
  const m = chatStore.add(chatConv(), me, text, { unread: !open }); if (!m) return;
  msgChanged(S.chatId);   // refreshes the open live panel too
  if (!open && !me) { S.chatUnread++; chatBadges(); }
}
function chatSend(raw) {
  const text = PLChat.clean(raw); if (!text) return false;
  if (!S.role) return false;
  if (S.callCtx && S.callCtx.peer) return sendMessage(S.callCtx.peer, text);   // peer to peer while connected, otherwise the encrypted mailbox
  if (!chatOut.allow()) { toast("رسائل كثيرة، انتظر لحظة", 2500, "err"); return false; }
  if (!(S.rtc && S.rtc.send("ctl", { k: "chat", text }))) { toast("الدردشة تحتاج اتصالاً مباشراً بين الجهازين، انتظر اكتماله", 3500, "err"); return false; }
  chatPush(true, text); return true;
}
function chatReceive(m, ch) {
  if (!S.role) return;                       // no live session (e.g. after panic): drop it
  const text = PLChat.parseIncoming(m, ch);  // refuses anything that did not arrive over a data channel
  if (!text || !chatIn.allow()) return;
  chatPush(false, text);
  if ($("#chat-panel").hidden) { playNotify(); toast("رسالة جديدة: " + (text.length > 40 ? text.slice(0, 40) + "…" : text), 2500); }
}
// Wipes the live chat UI; `discard` also deletes this session's conversation from the archive (panic).
function chatReset(discard) {
  if (discard && S.chatId) chatStore.dropSince(S.chatId, S.chatSince || 0);
  if (discard) { S.msgKey = null; if (typeof renderMsgThread === "function") { renderMsgThread(); renderMsgList(); } }
  S.chatId = null; S.chatUnread = 0; chatBadges(); chatOut = PLChat.limiter(8, 10000); chatIn = PLChat.limiter(30, 10000);
  if ($("#chat-log")) $("#chat-log").textContent = "";
  if ($("#chat-input")) $("#chat-input").value = "";
  if ($("#chat-panel")) $("#chat-panel").hidden = true;
}
function chatWhen(t) { return new Date(t).toLocaleString("ar", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); }
// One saved conversation as a chat-style view; `stats` (end of a session) adds the old summary rows on top.
function openChatThread(id, stats) {
  const c = chatStore.get(id) || { peer: "", msgs: [], kind: "support", at: Date.now() };
  const body = el("div");
  const st = stats;
  if (st) {
    const sum = el("div", "chat-sum"); const add = (l, v) => { const s = el("span", null, l + ": "); s.append(el("strong", null, v)); sum.append(s); };
    add("النوع", st.kind === "call" ? "مكالمة" : "دعم عن بُعد"); add("المدة", fmtDuration(st.secs));
    add("الملفات", st.files ? `${st.files} · ${fmtBytes(st.bytes)}` : "لا ملفات"); add("الاتصال", st.relay ? "عبر وسيط TURN" : "مباشر");
    body.append(sum);
  }
  const thread = el("div", "chat-thread"), log = el("div", "chat-log"); thread.append(log); body.append(thread);
  chatFill(log, c.msgs, id); if (!c.msgs.length && stats) log.firstChild.textContent = "لا رسائل في هذه الجلسة.";
  const title = stats ? (stats.kind === "call" ? "انتهت المكالمة" : "انتهت جلسة الدعم") : (c.peer || "محادثة");
  const actions = [];
  if (c.msgs.length) actions.push({ label: "حذف المحادثة", class: "danger", onClick: () => { chatStore.remove(id); toast("حُذفت المحادثة"); openChatArchive(); return false; } });
  actions.push({ label: "الأرشيف", class: "ghost", onClick: () => { openChatArchive(); return false; } }, { label: "تم", class: "primary" });
  openModal({ title, sub: stats ? (stats.peer ? stats.peer + " · " : "") + "محفوظ على هذا الجهاز فقط." : chatWhen(c.at), body, wide: true, actions });
}
function openChatArchive() {
  const list = chatStore.list(), body = el("div");
  if (!list.length) body.append(el("p", null, "لا محادثات محفوظة. الدردشة أثناء المكالمات والجلسات تُحفظ هنا على هذا الجهاز فقط، ولا تُرسل لأي خادم."));
  for (const c of list) {
    const b = el("button", "conv"); const top = el("div", "top");
    top.append(el("strong", null, (c.peerId && PLHub.data.nameOf(c.peerId)) || c.peer || "محادثة"), el("span", "muted small", chatWhen(c.last || c.at)));
    const last = c.msgs[c.msgs.length - 1];
    b.append(top, el("div", "prev", (last.me ? "أنت: " : "") + last.text), el("div", "muted small", c.msgs.length + " رسالة · " + (c.kind === "support" ? "دعم عن بُعد" : "محادثة")));
    b.onclick = () => openChatThread(c.id); body.append(b);
  }
  const actions = [];
  if (list.length) actions.push({ label: "حذف الكل", class: "danger", onClick: async () => {
    if (await askConfirm("حذف كل المحادثات", "ستُحذف كل المحادثات المحفوظة من هذا الجهاز نهائياً.", "حذف الكل")) { chatStore.clear(); toast("حُذفت كل المحادثات"); }
    openChatArchive(); return false; } });
  actions.push({ label: "إغلاق", class: "primary" });
  openModal({ title: "المحادثات", sub: "محفوظة محلياً على هذا الجهاز فقط", body, wide: true, actions });
}

// ---------------------------------------------------------------- messenger: conversations with contacts, even when they are offline
// In a call the message goes peer to peer; otherwise it is encrypted on this device and left in the hub's mailbox until delivered.
const PLM = PLMsg.create({
  store: chatStore, chat: PLChat, e2e: PLE2E, pins: PLE2E.pins(localStorage),
  getKey: () => PLHub.data.e2eKey(), setKey: (k) => PLHub.data.setE2eKey(k), getAcct: () => PLHub.data.account(),
  isBlocked: (id) => PLHub.data.blocked().includes(id),
  allowFrom: (id) => PLHub.data.isContact(id) || PLHub.data.prefs().allowUnknown,
  nameOf: (id) => PLHub.data.nameOf(id),
  onChange: (convId) => msgChanged(convId),
  onIncoming: (convId, from, text) => msgIncoming(convId, from, text),
  onKeyChange: (id) => toast("تغيّر رمز الأمان لـ " + (PLHub.data.nameOf(id) || PLHub.fmt(id)) + ". قارنه معه قبل أن تثق بالرسائل.", 7000, "err"),
});
S.msgKey = null;   // the open conversation: a contact id, or "s:<conv id>" for a saved support session
function msgRows() {
  const rows = [], seen = new Set();
  for (const c of chatStore.list()) {
    const sup = c.kind === "support";
    rows.push({ key: sup ? "s:" + c.id : c.peerId, conv: c, peerId: sup ? "" : c.peerId,
      name: sup ? "دعم عن بُعد · " + (c.peer || "جلسة") : (PLHub.data.nameOf(c.peerId) || c.peer || PLHub.fmt(c.peerId)) });
    if (!sup) seen.add(c.peerId);
  }
  for (const ct of PLHub.data.contacts()) if (!seen.has(ct.id)) rows.push({ key: ct.id, conv: null, peerId: ct.id, name: ct.name });
  return rows;
}
const msgRow = (key) => msgRows().find((r) => r.key === key) || null;
const msgConvOf = (row) => (row ? (row.peerId ? chatStore.byPeer(row.peerId) : row.conv) : null);
function renderMsgBadge() {
  const n = chatStore.unreadTotal(), b = $("#nav-msgs-badge");
  if (b) { b.hidden = !n; b.textContent = n > 9 ? "9+" : String(n); }
}
function renderMsgList() {
  const box = $("#msg-list"); if (!box) return;
  box.textContent = "";
  const rows = msgRows();
  $("#msg-empty").hidden = rows.length > 0;
  for (const r of rows) {
    const c = msgConvOf(r), last = c && c.msgs[c.msgs.length - 1];
    const b = el("button", "item msg-row" + (r.key === S.msgKey ? " active" : "")); b.dataset.key = r.key;
    const av = el("span", "avatar"); paintAvatar(av, r.name, r.peerId || r.key);
    const grow = el("div", "grow"); grow.append(el("div", "title", r.name), el("div", "sub msg-prev", last ? (last.me ? "أنت: " : "") + last.text : "ابدأ محادثة"));
    b.append(av, grow);
    const u = c ? c.unread || 0 : 0;
    if (u) { const bd = el("b", "chat-badge", u > 9 ? "9+" : String(u)); b.append(bd); }
    b.onclick = () => msgOpen(r.key);
    box.append(b);
  }
}
function msgViewing(convId) { const c = msgConvOf(msgRow(S.msgKey)); return document.body.dataset.view === "messages" && !!c && c.id === convId; }
function renderMsgThread() {
  const row = msgRow(S.msgKey), c = msgConvOf(row);
  $("#msg-pane").classList.toggle("empty", !row);
  $("#msg-title").textContent = row ? row.name : "اختر محادثة";
  $("#msg-form").hidden = !row || !row.peerId;
  $("#msg-call").hidden = $("#msg-video").hidden = !row || !row.peerId; $("#msg-del").hidden = !c;
  const log = $("#msg-log");
  if (!row) { log.textContent = ""; $("#msg-safety").textContent = ""; return; }
  chatFill(log, c ? c.msgs : [], c ? c.id : null);
  if (c) { chatStore.markRead(c.id); renderMsgBadge(); }
}
function msgOpen(key) {
  S.msgKey = key; renderMsgThread(); renderMsgList();
  const row = msgRow(key); $("#msg-safety").textContent = "";
  if (row && row.peerId && H.c && H.c.ready) PLM.safety(row.peerId).then((n) => { if (S.msgKey === key && n) $("#msg-safety").textContent = "🔒 رمز الأمان " + n; }).catch(() => {});
  if (row && row.peerId) $("#msg-input").focus();
}
function msgChanged(convId) {
  renderMsgBadge();
  if (document.body.dataset.view === "messages") { if (msgViewing(convId)) renderMsgThread(); renderMsgList(); }
  const live = convId === S.chatId && chatStore.get(convId); if (live && !$("#chat-panel").hidden) { chatFill($("#chat-log"), live.msgs, convId); chatStore.markRead(convId); }
}
function msgIncoming(convId, from, text) {
  if (msgViewing(convId) || (convId === S.chatId && !$("#chat-panel").hidden)) return;
  playNotify();
  toast((PLHub.data.nameOf(from) || PLHub.fmt(from)) + ": " + (text.length > 50 ? text.slice(0, 50) + "…" : text), 4000);
}
// One entry point for "send this text to this person": P2P inside a call with them, the encrypted mailbox otherwise.
function sendMessage(peerId, raw, peerName) {
  const text = PLChat.clean(raw); if (!text) return false;
  if (!chatOut.allow()) { toast("رسائل كثيرة، انتظر لحظة", 2500, "err"); return false; }
  if (S.role && S.callCtx && S.callCtx.peer === peerId && S.rtc && S.rtc.send("ctl", { k: "chat", text })) { chatPush(true, text); return true; }
  if (!H.c || !H.c.ready) { toast("غير متصل بالخادم. لا يمكن إرسال رسالة الآن.", 3500, "err"); return false; }
  PLM.send(peerId, text, peerName);
  return true;
}
function msgSendFromView() {
  const row = msgRow(S.msgKey); if (!row || !row.peerId) return;
  const i = $("#msg-input"); if (sendMessage(row.peerId, i.value, row.name)) i.value = "";
  i.focus();
}
S.links = 0;
async function revokeSupportLinks() {
  const a = PLHub.data.account(), hub = PLHub.data.hubUrl();
  if (!S.links || !a || !hub) return;
  S.links = 0;
  try { await PLHub.linkRevoke(hub, a); } catch (e) {}
}
async function shareInvite() {
  const code = S.code || S.lanCode;
  if (!code) return toast("انتظر حتى يجهز الرمز أولاً", 3000, "err");
  const a = PLHub.data.account(), hub = PLHub.data.hubUrl();
  if (a && hub && /^PL1\./.test(code)) {
    try {
      const L = await PLHub.linkCreate(hub, a, code); S.links++;
      const lm = `أحتاج مساعدتك عبر sawa.
افتح الرابط (يعمل مرة واحدة وينتهي خلال ساعة):
${L.url}`;
      if (navigator.share) navigator.share({ title: "sawa", text: lm }).catch(() => {}); else copy(lm, "تم نسخ رابط الدعم المؤقت");
      return;
    } catch (e) { /* hub unreachable: fall back to the raw code below */ }
  }
  const msg = `أحتاج مساعدتك عبر sawa.\nافتح التطبيق ثم «الدعم عن بُعد» ← «اتصل بجهاز» وألصق الرمز:\n${code}`;
  if (navigator.share) navigator.share({ title: "sawa", text: msg }).catch(() => {});
  else copy(msg, "تم نسخ رسالة الدعم");
}
async function showServerQr() {
  const hub = PLHub.data.hubUrl();
  if (!hub) return toast("لم يُضبط عنوان الخادم بعد", 3000, "err");
  const text = "PLH1." + hub;
  const wrap = el("div");
  wrap.innerHTML = `<div class="qr-box" id="srv-qr"><span class="muted small">جارٍ التحميل…</span></div><p class="muted small" style="text-align:center">امسح الرمز من تطبيق الهاتف لإعداد الخادم مرة واحدة، ثم أنشئ حسابك.</p>`;
  openModal({ title: "بطاقة إعداد الهاتف", sub: hub, body: wrap, wide: true, actions: [{ label: "نسخ العنوان", class: "ghost", onClick: () => { copy(hub); return false; } }, { label: "تم", class: "primary" }] });
  try { wrap.querySelector("#srv-qr").innerHTML = await Bridge.req("qr", { text }); } catch (e) {}
}
function showDiagnostics() {
  const st = (S.rtc && S.rtc.stats) || {};
  const ice = (A.ice || []).map((x) => (Array.isArray(x.urls) ? x.urls : [x.urls]).map((u) => u.split("?")[0]).join(","));
  const report = {
    version: (A.config && A.config.version) || "2.1.2",
    hub: PLHub.data.hubUrl(), account: PLHub.data.account() ? "ok" : "none",
    devtest: (() => { try { return JSON.parse(localStorage.getItem("pl_devtest") || "null"); } catch (e) { return null; } })(),
    quality: PLQuality.LEVELS[S.q.level].id,
    ice, path: st.path || "n/a", rtt_ms: st.rtt != null ? Math.round(st.rtt * 1000) : null,
    in: st.inW ? `${st.inW}x${st.inH} ${Math.round(st.inFps || 0)}fps ${st.inKbps || 0}kbps` : null,
    out: st.outW ? `${st.outW}x${st.outH} ${Math.round(st.outFps || 0)}fps ${st.outKbps || 0}kbps` : null,
    fallback: S.usingFallback, platform: navigator.userAgent,
  };
  const wrap = el("div");
  wrap.innerHTML = `<p>انسخ التقرير عند طلب المساعدة؛ لا يحتوي مفتاح حسابك ولا محتوى مكالماتك.</p><div class="code-block" id="diag-code"></div>`;
  wrap.querySelector("#diag-code").textContent = JSON.stringify(report, null, 2);
  openModal({ title: "تشخيص الاتصال", body: wrap, wide: true, actions: [
    { label: "نسخ التقرير", class: "ghost", onClick: () => { copy(JSON.stringify(report, null, 2)); return false; } },
    { label: "تم", class: "primary" },
  ] });
}
async function renderSafety() {
  const n = S.hubCall && S.rtc && S.rtc.connected ? await S.rtc.safetyNumber() : null;
  S.safety = n || "";
  const elx = $("#safety"); elx.hidden = !n; if (n) elx.textContent = "🔒 " + n;
  const ce = $("#c-safety"); ce.hidden = !n; if (n) ce.textContent = "رمز الأمان " + n;
}
setInterval(() => renderSafety().catch(() => {}), 2000);
function renderStat() {
  const st = S.rtc && S.rtc.stats ? S.rtc.stats : {};
  const parts = [S.statusText || "جاهز"];
  if (S.usingFallback) parts.push("وضع احتياطي");
  else if (S.rtc && S.rtc.connected) {
    if (S.role === "controller" && st.inW) parts.push(`${st.inW}×${st.inH} ${Math.round(st.inFps || 0)}fps ${st.inKbps || 0}kbps`);
    if (S.role === "host" && st.outW) parts.push(`${st.outW}×${st.outH} ${Math.round(st.outFps || 0)}fps ${st.outKbps || 0}kbps${st.hwEncoder ? " HW" : ""}`);
    if (st.path) parts.push(/relay/.test(st.path) ? "عبر وسيط" : "مباشر");
    if (st.rtt != null) parts.push(Math.round(st.rtt * 1000) + "ms");
  }
  setMeta($("#stat"), parts);
}
setInterval(renderStat, 2000);

// ---------------------------------------------------------------- settings / support helpers
function renderRecentDevice() {
  let r = null; try { r = JSON.parse(localStorage.getItem("pl_last")); } catch (e) {}
  const box = $("#recent-devices"); if (!box) return;
  box.hidden = !(r && Date.now() - r.at < 24 * 3600 * 1000);
  if (!box.hidden) { $("#recent-device").textContent = "إعادة الاتصال بآخر جهاز · " + new Date(r.at).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" }); $("#recent-device").onclick = () => connect(r.code); }
}
function changeServerDialog() {
  const wrap = el("div");
  wrap.innerHTML = `<p>عند تغيير الخادم يجب إنشاء حساب جديد أو استعادة حساب موجود. سيبقى سجل المكالمات وجهات الاتصال على هذا الجهاز.</p><label class="field"><span>عنوان الخادم</span><input id="srv-url" dir="ltr" value="${escapeHtml(PLHub.data.hubUrl())}" placeholder="https://hub.example.com"></label><div class="msg" id="srv-msg"></div>`;
  openModal({ title: "الخادم", body: wrap, actions: [
    { label: "إلغاء", class: "ghost" },
    { label: "حفظ ومتابعة", class: "primary", onClick: async () => {
      const url = wrap.querySelector("#srv-url").value.trim();
      if (!PLHub.okUrl(url)) { wrap.querySelector("#srv-msg").textContent = "العنوان يجب أن يبدأ بـ https://"; return false; }
      PLHub.data.setHubUrl(url);
      if (PLHub.data.account()) {
        if (!(await askConfirm("تغيير الخادم", "سيُحذف الحساب الحالي من هذا الجهاز (وتبقى جهات الاتصال). هل أنت متأكد؟", "تغيير"))) return false;
        PLHub.data.setAccount(null); if (H.c) { H.c.close(); H.c = null; }
      }
      closeModal(); openOnboarding(1);
    } },
  ] });
}

// ---------------------------------------------------------------- wiring
function wireEvents() {
  $$("[data-view]").forEach((b) => b.onclick = () => show(b.dataset.view));
  $("#me-chip").onclick = () => show("settings");
  $("#btn-panic").onclick = panic;
  PLTest.mount($("#device-test"), { hubUrl: () => PLHub.data.hubUrl(), ask: (q) => askConfirm("اختبار السماعة", q, "نعم، سمعت", false) });
  document.addEventListener("keydown", (e) => { if (e.ctrlKey && e.shiftKey && (e.key === "X" || e.key === "x")) { e.preventDefault(); panic(); } });
  $("#btn-new-call").onclick = () => {
    if (!PLHub.data.account()) return openOnboarding();
    const wrap = el("div");
    wrap.innerHTML = `<label class="field"><span>رقم أو جهة اتصال</span><input id="nc-num" dir="ltr" inputmode="numeric" placeholder="000-000-000"></label><div class="msg" id="nc-msg"></div><div class="muted small" style="margin:4px 0 8px">أو اختر من جهات الاتصال</div><div class="choice-list" id="nc-list"></div>`;
    const list = wrap.querySelector("#nc-list");
    for (const ct of PLHub.data.contacts().slice(0, 6)) {
      const b = el("button", "choice"); b.innerHTML = `<svg class="i"><use href="#i-phone"/></svg><span><strong>${ct.name}</strong><small>${PLHub.fmt(ct.id)}</small></span>`;
      b.onclick = () => { closeModal(); dial(ct.id); }; list.append(b);
    }
    if (!list.children.length) list.append(el("div", "muted small", "لا جهات اتصال محفوظة — أضف واحدة أولاً."));
    openModal({ title: "مكالمة جديدة", body: wrap, actions: [
      { label: "إلغاء", class: "ghost" },
      { label: "اتصال", class: "primary", onClick: () => {
        const id = PLHub.norm(wrap.querySelector("#nc-num").value);
        if (id.length !== 9) { wrap.querySelector("#nc-msg").textContent = "الرقم 9 أرقام"; return false; }
        dial(id);
      } },
    ] });
  };
  $("#btn-add-contact-top").onclick = addContactDialog;
  $("#btn-add-contact").onclick = addContactDialog;
  $("#empty-add").onclick = addContactDialog;
  $("#btn-myqr").onclick = showMyQr;
  $("#btn-share-contact").onclick = showMyQr;
  $("#btn-copy-number").onclick = () => { const a = PLHub.data.account(); if (a) copy(PLHub.fmt(a.id), "تم نسخ رقمك"); };
  $("#contact-search").oninput = () => renderContacts();
  $("#clear-log").onclick = async () => { if (await askConfirm("مسح سجل المكالمات", "سيُمسح السجل من هذا الجهاز نهائياً.", "مسح")) { PLHub.data.clearLog(); renderLog(); toast("تم مسح السجل"); } };
  $("#btn-safety-info").onclick = () => openModal({ title: "رمز الأمان", body: "<p>بعد اتصال المكالمة يظهر رمز من 24 رقماً للطرفين. اقرأه بصوتك وقارنه: إن تطابق فالوسيط لم يبدّل مفاتيح التشفير. الرمز لا يُخزَّن ولا يُرسل لأي خادم.</p><p>إن اختلف الرمز، أنهِ المكالمة فوراً.</p>" });

  $("#share-start").onclick = () => startShare(false);
  $("#call-start").onclick = () => startShare(true);
  $("#share-stop").onclick = stopShare;
  $("#screen-toggle").onclick = toggleScreen;
  $("#host-stop").onclick = () => (S.hubCall ? hangup() : stopShare());
  $("#host-leave").onclick = () => (S.hubCall ? hangup() : stopShare());
  $("#share-copy-lan").onclick = () => copy($("#share-code-lan").value, "تم نسخ رمز الشبكة المحلية");
  $("#share-copy").onclick = () => copy($("#share-code").value, "تم نسخ رمز الاتصال");
  $("#connect-go").onclick = () => connect($("#connect-code").value);
  $("#connect-paste").onclick = async () => { try { const t = await navigator.clipboard.readText(); $("#connect-code").value = t; if (/PL1\./.test(t)) connect(t); } catch (e) { toast("تعذّر قراءة الحافظة", 3000, "err"); } };
  $("#connect-code").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); connect(e.target.value); } });
  $("#call-voice").onclick = toggleVoice; $("#call-video").onclick = toggleVideo;
  $("#c-mic").onclick = toggleVoice; $("#c-cam").onclick = toggleVideo;
  $("#c-screen").onclick = () => { if (S.role === "host") toggleScreen(); else toast("اطلب من الطرف الآخر مشاركة الشاشة"); };
  $("#chat-toggle").onclick = () => chatToggle(); $("#c-chat").onclick = () => chatToggle(); $("#chat-close").onclick = () => chatToggle(false);
  $("#chat-archive-open").onclick = openChatArchive; 
  $("#msg-form").onsubmit = (e) => { e.preventDefault(); msgSendFromView(); };
  $("#msg-input").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); msgSendFromView(); } };
  $("#msg-call").onclick = () => { const r = msgRow(S.msgKey); if (r && r.peerId) dial(r.peerId); };
  $("#msg-video").onclick = () => { const r = msgRow(S.msgKey); if (r && r.peerId) dial(r.peerId, true); };
  $("#msg-del").onclick = async () => { const c = msgConvOf(msgRow(S.msgKey)); if (c && await askConfirm("حذف المحادثة", "ستُحذف هذه المحادثة من هذا الجهاز فقط.", "حذف")) { chatStore.remove(c.id); if (S.chatId === c.id) chatReset(false); renderMsgThread(); renderMsgList(); renderMsgBadge(); toast("حُذفت المحادثة"); } };
  $("#msg-clear").onclick = async () => { if (await askConfirm("حذف كل المحادثات", "ستُحذف كل المحادثات المحفوظة من هذا الجهاز نهائياً.", "حذف الكل")) { chatStore.clear(); S.msgKey = null; chatReset(false); renderMsgThread(); renderMsgList(); renderMsgBadge(); toast("حُذفت كل المحادثات"); } };
  renderMsgBadge();
  $("#chat-form").onsubmit = (e) => { e.preventDefault(); const i = $("#chat-input"); if (chatSend(i.value)) i.value = ""; i.focus(); };
  $("#chat-input").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#chat-form").dispatchEvent(new Event("submit", { cancelable: true })); } };
  $("#c-end").onclick = () => (S.hubCall ? hangup() : endSession());
  $("#ft-send").onclick = () => S.role ? Bridge.req("ft.pick", { role: S.role }).catch((e) => toast(e.message)) : toast("ابدأ جلسة أولاً");
  $("#ft-list").onclick = () => sendToPeer({ k: "ft-list" });
  $("#fullscreen").onclick = goFullscreen;
  $("#session-side-toggle").onclick = () => toggleSessionSide();
  $("#side-close").onclick = () => toggleSessionSide(false);
  $("#session-back").onclick = () => { if (S.hubCall) hangup(); else if (S.role === "host" && S.shareInfo && S.shareInfo.state !== "off") stopShare(); else endSession(); };
  $("#disconnect").onclick = () => (S.hubCall ? hangup() : (S.role === "host" ? stopShare() : endSession()));
  $("#host-allow-control").onchange = (e) => { S.allowControl = e.target.checked; if (!S.allowControl) Bridge.fire("input.release"); };
  $("#host-allow-files").onchange = (e) => { S.allowFiles = e.target.checked; };
  $("#inc-accept").onclick = acceptIncoming; $("#inc-reject").onclick = rejectIncoming;

  $("#dl-add").onclick = async () => {
    const url = $("#dl-url").value.trim(); if (!url) return;
    try { await Bridge.req("dl.add", { url }); $("#dl-url").value = ""; } catch (e) { toast("رابط غير صالح: " + e.message, 5000, "err"); }
  };
  $("#dl-url").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#dl-add").click(); });
  $("#dl-open").onclick = () => Bridge.req("open", { what: "downloads" });
  $$("[data-open]").forEach((b) => (b.onclick = () => Bridge.req("open", { what: b.dataset.open })));
  $$("[data-file-tab]").forEach((b) => (b.onclick = () => {
    $$("[data-file-tab]").forEach((x) => x.classList.toggle("active", x === b));
    $("#file-tab-transfers").hidden = b.dataset.fileTab !== "transfers";
    $("#file-tab-downloads").hidden = b.dataset.fileTab !== "downloads";
  }));
  const dz = $("#drop-zone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("hot"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("hot"); }));

  $("#set-name-save").onclick = () => {
    if (!PLHub.data.account()) return openOnboarding();
    const name = $("#set-name").value.trim().slice(0, 40);
    if (!name) return setText("#set-name-msg", "أدخل اسماً");
    PLHub.data.setName(name); if (H.c) H.c.rename(name);
    renderAccount(); setText("#set-name-msg", "تم حفظ الاسم"); toast("تم تحديث الاسم");
  };
  $("#set-save").onclick = async () => {
    try {
      await Bridge.req("settings.set", { values: { lan_also: $("#set-lan").checked, password: $("#set-password").value, access: $("#set-access").value, connections: Number($("#set-conns").value) || 8 } });
      setText("#set-msg", "تم الحفظ (يُطبَّق في المشاركة القادمة)"); $("#set-msg").className = "msg ok";
    } catch (e) { setText("#set-msg", e.message); $("#set-msg").className = "msg err"; }
  };
  $("#pref-unknown").onchange = (e) => { PLHub.data.setPref("allowUnknown", e.target.checked); toast(e.target.checked ? "ستُقبل مكالمات الأرقام غير المحفوظة" : "ستُرفض مكالمات الأرقام غير المحفوظة"); };
  $("#pref-ring").onchange = (e) => PLHub.data.setPref("ring", e.target.checked);
  $("#pref-theme").onchange = (e) => { PLHub.data.setPref("theme", e.target.value); PLTheme.apply(e.target.value); };
  $("#pref-simple").onchange = (e) => { PLHub.data.setPref("simple", e.target.checked); applySimple(); toast(e.target.checked ? "تم تشغيل الوضع البسيط" : "تم إيقاف الوضع البسيط"); };
  $("#set-ringtone").onchange = (e) => { PLHub.data.setPref("ringtone", e.target.value); toast("تم تغيير نغمة الرنين"); };
  $("#test-ringtone").onclick = previewRingtone;
  $("#pref-notify").onchange = (e) => { PLHub.data.setPref("notify", e.target.checked); if (e.target.checked) playNotify(true); };
  $("#set-notifytone").onchange = (e) => { PLHub.data.setPref("notifytone", e.target.value); playNotify(true); };
  $("#test-notifytone").onclick = () => playNotify(true);
  $("#btn-server-qr").onclick = showServerQr;
  $("#btn-diag").onclick = showDiagnostics;
  $("#share-invite").onclick = shareInvite;
  $("#btn-backup").onclick = createBackup;
  $("#ob-backup").onclick = createBackup;
  $("#btn-rotate").onclick = rotateToken;
  $("#btn-server").onclick = changeServerDialog;
  $("#btn-advanced").onclick = changeServerDialog;

  $("#ob-create").onclick = createAccount;
  $("#ob-done").onclick = finishOnboarding;
  $("#ob-show-qr").onclick = showMyQr;
  $("#ob-restore-go").onclick = () => restoreAccount($("#ob-restore").value);
  $("#ob-skip").onclick = skipOnboarding;
  $("#ob-server-help").onclick = () => toast("الخادم يوجّه الرنين فقط، ويُشغّله من ينشر التطبيق. لا يرى مكالماتك.", 6000);
  $("#ob-name").addEventListener("keydown", (e) => { if (e.key === "Enter") createAccount(); });
}

// ---------------------------------------------------------------- boot
(async function main() {
  wireEvents();
  try { await Bridge.connect(); } catch (e) { toast("تعذّر الاتصال ببرنامج الخلفية", 8000, "err"); return; }
  S.hello = await Bridge.req("hello");
  A.config = S.hello.config || {};
  window.PL_CONFIG = Object.assign(window.PL_CONFIG || {}, { hub: A.config.hub || "" });
  if (A.config.hub && !PLHub.data.hubUrl()) PLHub.data.setHubUrl(A.config.hub);
  const st = S.hello.settings || {};
  $("#set-password").value = st.password || ""; $("#set-lan").checked = st.lan_also !== false;
  $("#set-access").value = st.access || "internet"; $("#set-conns").value = st.connections || 8;
  const prefs = PLHub.data.prefs(); $("#pref-unknown").checked = prefs.allowUnknown !== false; $("#pref-ring").checked = prefs.ring !== false;
  $("#set-ringtone").value = prefs.ringtone || "persistlink";
  $("#pref-notify").checked = prefs.notify !== false;
  $("#set-notifytone").value = prefs.notifytone || "persistlink";
  applySimple();
  setText("#version", "الإصدار " + (A.config.version || "2.1.2"));
  renderDownloads(S.hello.downloads || []);
  if (S.hello.share && S.hello.share.state !== "off") onShare(S.hello.share);
  const seed = S.hello.seed;
  if (seed && seed.restore && localStorage.getItem("pl_seed_restore") !== seed.restore) {
    try { await PLHub.restore(seed.restore); localStorage.setItem("pl_seed_restore", seed.restore); (seed.contacts || []).forEach((c) => PLHub.data.addContact(c.id, c.name)); }
    catch (e) { toast("رمز الاستعادة المعدّ غير صالح", 6000, "err"); }
  } else if (seed && seed.hub && !PLHub.data.account()) {
    try { PLHub.data.setHubUrl(seed.hub); PLHub.data.setAccount(await PLHub.register(seed.hub, seed.name || "مستخدم")); (seed.contacts || []).forEach((c) => PLHub.data.addContact(c.id, c.name)); }
    catch (e) { toast("تعذّر إعداد الحساب تلقائياً: " + e.message, 6000, "err"); }
  }
  const testing = ["auto_share", "auto_connect", "hub", "dial", "auto_accept"].some((k) => S.hello.test && S.hello.test[k]);
  const skipped = localStorage.getItem("pl_skipped") === "1";
  if (!PLHub.data.account() && !skipped && !testing) {
    openOnboarding(1);
  } else {
    closeOnboarding();
    if (S.hello.share && S.hello.share.state !== "off") show("support"); else show("calls");
    await hubInit();
  }
  if (S.hello.test && S.hello.test.hub && !PLHub.data.account()) {
    PLHub.data.setHubUrl(S.hello.test.hub);
    PLHub.data.setAccount(await PLHub.register(S.hello.test.hub, S.hello.test.name || "T"));
    await hubInit();
  }
  renderRecentDevice();
  if (S.hello.test && S.hello.test.dial) setTimeout(async () => { let id = null; for (let i = 0; i < 120 && !id; i++) { id = await Bridge.req("test.code_read"); if (!id) await new Promise((r) => setTimeout(r, 500)); } dial(id); }, 1500);
  handleDeepLink();
  runTestHooks(S.hello.test || {});
})();

async function openSupportToken(tok) {
  if (/^PL1\./.test(tok)) return connect(tok);
  const hub = PLHub.data.hubUrl();
  if (!hub) { toast("اضبط الخادم أولاً ثم أعد فتح الرابط", 4500, "err"); return; }
  try { connect((await PLHub.linkRedeem(hub, tok)).code); }
  catch (e) { toast("الرابط منتهي أو استُخدم من قبل", 5000, "err"); }
}
function handleDeepLink() {
  const raw = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (!raw) return;
  history.replaceState(null, "", location.pathname + location.search);
  const call = raw.match(/^call\/(\d{9})$/);
  if (call) {
    if (!PLHub.data.account()) { openOnboarding(); return; }
    let n = 0;
    const t = setInterval(() => {
      if (H.c && H.c.ready) { clearInterval(t); dial(call[1]); }
      if (++n > 40) { clearInterval(t); if (!H.c || !H.c.ready) toast("تعذّر الاتصال بالخادم، تحقق من الشبكة", 4500); }
    }, 250);
    return;
  }
  const sup = raw.match(/^support\/(.+)$/);
  if (sup) openSupportToken(decodeURIComponent(sup[1]));
}

// ---------------------------------------------------------------- automated runs only
async function runTestHooks(t) {
  if (t.mute_audio) $("#audio-remote").muted = true;
  if (t.no_inject) { S.allowControl = false; $("#host-allow-control").checked = false; }
  if (t.auto_share) startShare(!!t.call_only);
  if (t.auto_connect && !t.hub) {
    let code = null;
    for (let i = 0; i < 120 && !code; i++) { code = await Bridge.req("test.code_read"); if (!code) await new Promise((r) => setTimeout(r, 500)); }
    connect(code);
  }
  if (t.call_after) setTimeout(async () => { await toggleVoice(); await toggleVideo(); }, t.call_after * 1000);
  if (t.screen_after) setTimeout(toggleScreen, t.screen_after * 1000);
  if (t.input_after) setTimeout(() => { for (let i = 0; i < 5; i++) sendInput({ k: "mouse", type: "move", x: .5, y: .5 }); }, t.input_after * 1000);
  if (t.send_file_after && t.send_file) setTimeout(() => Bridge.req("ft.send_paths", { role: S.role, paths: [t.send_file] }), t.send_file_after * 1000);
  if (t.drop_after) setTimeout(() => { if (S.sig && S.sig.ws) S.sig.ws.close(); }, t.drop_after * 1000);
  if (t.report_after) setTimeout(async () => {
    const extra = {};
    if (S.rtc && S.rtc.pc.connectionState !== "closed") {
      try {
        extra.receivers = S.rtc.pc.getReceivers().map((r) => ({ kind: r.track.kind, muted: r.track.muted, state: r.track.readyState }));
        extra.local = Object.fromEntries(Object.entries(S.rtc.local).map(([k, l]) => [k, l.stream.getTracks().map((t) => ({ kind: t.kind, muted: t.muted, state: t.readyState, enabled: t.enabled }))]));
        extra.outbound = []; extra.sources = []; extra.inbound = []; extra.audioMax = S.rtc.audioMax || 0; extra.rmsMax = S.rmsMax || 0;
        (await S.rtc.pc.getStats()).forEach((x) => {
          if (x.type === "outbound-rtp") extra.outbound.push({ kind: x.kind, packets: x.packetsSent, bytes: x.bytesSent, frames: x.framesEncoded, w: x.frameWidth, active: x.active });
          if (x.type === "media-source") extra.sources.push({ kind: x.kind, level: x.audioLevel, energy: x.totalAudioEnergy, frames: x.frames, w: x.width });
          if (x.type === "inbound-rtp") extra.inbound.push({ kind: x.kind, packets: x.packetsReceived, frames: x.framesDecoded, w: x.frameWidth, level: x.audioLevel, energy: x.totalAudioEnergy });
        });
      } catch (e) { extra.err = String(e); }
    }
    Bridge.fire("test.report", { data: {
      role: S.role, connected: !!(S.rtc && S.rtc.connected), fallback: S.usingFallback, stats: S.rtc ? S.rtc.stats : null,
      marks: S.marks, remoteKinds: S.remoteKinds, inputCount: S.inputCount, transfers: Object.values(transfers),
      status: S.statusText, safety: S.safety || null, trace: S.rtc ? S.rtc.trace : null, ...extra } });
  }, t.report_after * 1000);
}
