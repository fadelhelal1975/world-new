// sawa mobile controller. Shares sig.js / rtc.js / ft.js with the desktop app.
const $ = (s) => document.querySelector(s);
const NATIVE = window.NativeFS || null;
const S = { sig: null, rtc: null, mic: false, cam: false, statusText: "", usingFallback: false, remoteKinds: [],
  wanted: new Set(), okIds: new Set(), mods: new Set(), zoom: { s: 1, x: 0, y: 0 }, scanStream: null, scanning: false,
  scanFor: null, pendingVideo: false, hubCall: false, callCtx: null, callTimer: null, callT0: 0 };
const CONF = window.PL_CONFIG || {};

function toast(t, ms = 3500, kind = "") {
  const e = $("#toast"); e.textContent = t; e.className = "toast show " + kind;
  clearTimeout(e._h); e._h = setTimeout(() => (e.className = "toast " + kind), ms);
}
function show(id) { for (const s of ["home", "scanner", "session"]) $("#" + s).hidden = s !== id; }
function showTab(name) {
  if (name === "messages" && typeof renderMsgList === "function") renderMsgList();
  document.querySelectorAll(".mpage").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  const body = $(".mbody"); if (body) body.scrollTop = 0;
}
function initials(name) { const s = String(name || "").trim(); if (!s) return "PL"; const p = s.split(/\s+/).filter(Boolean); return (p.length > 1 ? p[0][0] + p[1][0] : s.slice(0, 2)).toUpperCase(); }
function paintAvatar(el, name, id) { if (!el) return; el.textContent = initials(name); if (id) el.dataset.hue = [...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % 4; }
function copyText(text, ok = "تم النسخ") { try { if (NATIVE && NATIVE.writeClipboard) NATIVE.writeClipboard(text); else navigator.clipboard.writeText(text); toast(ok); } catch (e) { toast("تعذّر النسخ", 2500, "err"); } }
function safeMsg(e) { const m = String(e && e.message || e || ""); return { "insecure-hub": "العنوان يجب أن يبدأ بـ https", "timeout": "انتهت مهلة الاتصال", "pin-needed": "أدخل PIN", "bad-pin": "PIN غير صحيح", "bad-code": "الرمز غير صالح", "invalid phone": "أدخل رقم الهاتف بصيغة دولية، مثل +964…", "invalid phone or code": "تحقق من الرقم والرمز", "invalid code": "رمز التحقق غير صحيح", "phone already used": "هذا الرقم مرتبط بحساب آخر", "phone verification unavailable": "تحقق SMS غير مفعّل على الخادم بعد", "sms unavailable": "تعذّر الوصول لخدمة الرسائل" }[m] || m; }
window.onPhoneVerification = (raw) => {
  let event; try { event = JSON.parse(raw); } catch (e) { return; }
  const box = $("#phone-verify-msg"); if (!box) return;
  if (event.state === "sent") { box.textContent = "أُرسل الرمز إلى الرقم المنتهي بـ " + event.detail + "."; $("#phone-code").focus(); return; }
  if (event.state === "waiting") { box.textContent = "بانتظار الرمز… يمكنك إدخاله الآن."; return; }
  if (event.state === "verified") {
    const phone = $("#set-phone").value.trim(); PLHub.data.setProfilePhone(phone); $("#set-phone").value = PLHub.data.profilePhone(); $("#phone-code").value = "";
    box.textContent = "تم توثيق رقم الهاتف بنجاح."; return;
  }
  box.textContent = event.detail || "تعذّر التحقق من رقم الهاتف.";
};
function timeAgo(ts) { const d = Math.max(0, Date.now() - Number(ts || 0)) / 1000; if (d < 60) return "الآن"; if (d < 3600) return "قبل " + Math.round(d / 60) + " د"; if (d < 86400) return "قبل " + Math.round(d / 3600) + " س"; if (d < 172800) return "أمس"; return new Date(ts).toLocaleDateString("ar", { day: "numeric", month: "short" }); }
function fmtDuration(s) { s = Math.max(0, Math.round(s)); const p = (n) => String(n).padStart(2, "0"); return (s >= 3600 ? p(Math.floor(s / 3600)) + ":" : "") + p(Math.floor(s / 60) % 60) + ":" + p(s % 60); }
const fmtBytes = (n) => n == null ? "?" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB";
function setMeta(el, parts) { el.textContent = ""; parts.filter(Boolean).forEach((t, i) => { if (i) el.append(" · "); const b = document.createElement("bdi"); b.textContent = t; el.append(b); }); }

function askPin(title, sub = "6 أرقام على الأقل. لا يمكن استعادته.") {
  return new Promise((resolve) => {
    let done = false;
    const box = $("#pinbox"); $("#pin-title").textContent = title; $("#pin-sub").textContent = sub;
    $("#pin-input").value = ""; box.hidden = false; setTimeout(() => $("#pin-input").focus(), 60);
    const finish = (v) => { box.hidden = true; $("#pin-yes").onclick = $("#pin-no").onclick = null; done = true; resolve(v); };
    $("#pin-yes").onclick = () => { const v = $("#pin-input").value.trim(); if (v.length < 6) { $("#pin-sub").textContent = "6 خانات على الأقل"; return; } finish(v); };
    $("#pin-no").onclick = () => finish(null);
    box._cancel = () => { if (!done) finish(null); };
  });
}
function askText(title, value = "", type = "text") {
  return new Promise((resolve) => {
    let done = false;
    const box = $("#textbox"); $("#text-title").textContent = title; const inp = $("#text-input");
    inp.value = value; inp.type = type; inp.dir = "ltr"; box.hidden = false; setTimeout(() => inp.focus(), 60);
    const finish = (v) => { box.hidden = true; $("#text-yes").onclick = $("#text-no").onclick = null; done = true; resolve(v); };
    $("#text-yes").onclick = () => finish(inp.value.trim());
    $("#text-no").onclick = () => finish(null);
    box._cancel = () => { if (!done) finish(null); };
  });
}
function showCode(title, code) {
  $("#code-title").textContent = title; $("#code-text").value = code; $("#codebox").hidden = false;
  $("#code-copy").onclick = () => copyText(code);
  $("#code-close").onclick = () => ($("#codebox").hidden = true);
  $("#codebox")._cancel = () => ($("#codebox").hidden = true);
}

// ---------------------------------------------------------------- connection codes
function parseCode(text) {
  const m = String(text).match(/PL1\.[A-Za-z0-9_\-]+/);
  if (!m) throw new Error("bad code");
  return Code.parse(m[0]);
}
function remember(code) { try { localStorage.setItem("pl_last", JSON.stringify({ code, at: Date.now() })); } catch (e) {} }
function recent() { try { const r = JSON.parse(localStorage.getItem("pl_last")); return r && Date.now() - r.at < 24 * 3600 * 1000 ? r : null; } catch (e) { return null; } }

// ---------------------------------------------------------------- session
function connect(text) {
  let j;
  try { j = parseCode(text); } catch (e) { $("#home-msg").textContent = "هذا ليس رمز اتصال صحيحاً"; return; }
  $("#home-msg").textContent = "";
  openController(j.u, j.s, j.k);
  remember(String(text).match(/PL1\.[A-Za-z0-9_\-]+/)[0]);
}
function openController(url, sid, secret) {
  endSession(true);
  S.role = "controller";
  S.sessionStart = Date.now(); S.sessionTx = new Set();
  $("#session-title").textContent = "دعم عن بُعد";
  S.sig = new Signal(url, "controller", secret, sid);
  S.sig.on("state", (st, d) => setStatus({ connected: "متصل بالخادم", resumed: "استؤنفت الجلسة", reconnecting: `انقطع الاتصال، إعادة المحاولة (${Math.round(d / 1000)}ث)`, closed: "مغلق" }[st] || st));
  S.sig.on("error", (r) => { setStatus("خطأ: " + r); if (/secret|session|too many/.test(r)) { endSession(false); $("#home-msg").textContent = /too many/.test(r) ? "محاولات كثيرة خاطئة، انتظر 15 دقيقة" : "الرمز غير صحيح أو انتهت الجلسة"; } });
  S.sig.on("peer", (up) => { setStatus(up ? "الحاسوب متصل" : "الحاسوب غير متصل، بانتظار عودته"); if (up) { sendProfile(); sendFtResume(); if (S.rtc && !S.rtc.connected) sendToPeer({ k: "rtc-kick" }); } });
  S.sig.on("data", routePeer);
  S.sig.connect();
  show("session");
  $("#stage-msg").textContent = "جارٍ الاتصال...";
  if (NATIVE) NATIVE.keepScreenOn(true);
  const sig = S.sig;
  setTimeout(() => { // no picture after 15 s: explain instead of waiting silently
    if (S.sig !== sig || S.callMode || ($("#screen").srcObject && !$("#screen").hidden) || !$("#fallback").hidden) return;
    $("#stage-msg").textContent = !sig.welcomed ? "تعذّر الوصول إلى الخادم. تأكد من الإنترنت ومن صحة الرمز."
      : !sig.peerUp ? "الحاسوب غير متصل. تأكد أن المشاركة تعمل عليه وأن الرمز لم ينتهِ."
      : "اتصلنا بالحاسوب ولم تصل الصورة بعد، انتظر قليلاً أو أعد الاتصال.";
  }, 15000);
}
function endSession(keepHome) {
  const ctx = S.callCtx;
  if (ctx && ctx.accepted && ctx.startedAt) { const secs = Math.round((Date.now() - ctx.startedAt) / 1000); if (secs > 0) PLHub.data.patchLog(ctx.id, { duration: secs }); }
  const brief = S.sessionStart ? { secs: Math.round((Date.now() - S.sessionStart) / 1000), files: S.sessionTx ? S.sessionTx.size : 0 } : null;
  const chatId = S.chatId;
  if (brief && chatId) chatStore.setStats(chatId, { kind: S.hubCall ? "call" : "support", secs: brief.secs, files: brief.files, relay: !!(S.rtc && S.rtc.stats && /relay/.test(S.rtc.stats.path || "")) });
  if (S.rtc) { S.rtc.close(); S.rtc = null; }
  if (S.sig) { S.sig.close(); S.sig = null; }
  S.mic = S.cam = false; S.remoteKinds = []; setCallMode(false); S.role = null; S.callCtx = null; S.hubCall = false; S.wanted.clear(); S.okIds.clear(); S.mods.clear(); S.sessionStart = 0; S.sessionTx = new Set(); chatReset(false); if (typeof setMode === 'function') { S.mode = 'remote'; setMode('screen'); }
  $("#screen").srcObject = null; $("#cam-local").hidden = $("#cam-remote").hidden = $("#call-local").hidden = $("#call-remote").hidden = true;
  $("#keys").hidden = $("#files").hidden = true; resetZoom(); refreshButtons();
  $("#safety-pill").hidden = true; $("#safety-pill").textContent = "";
  if (NATIVE) NATIVE.keepScreenOn(false);
  if (!keepHome) {
    show("home"); showTab("calls"); renderRecent(); renderCalls();
    if (brief && brief.secs >= 2) toast(`انتهت الجلسة · ${fmtDuration(brief.secs)}${brief.files ? " · " + brief.files + " ملف" : ""}`, 5000);
    const saved = chatId && chatStore.get(chatId);
    if (brief && saved && saved.msgs.length) setTimeout(() => openThread(saved.kind === "support" ? "s:" + saved.id : saved.peerId, saved.stats), 300);   // chat-style session summary
  }
}
// Call-only: the PC shares no screen. The PC can turn screen sharing on later, and then this flips back automatically.
function setCallMode(on) {
  S.callMode = on;
  if (on) document.body.dataset.call = "1"; else delete document.body.dataset.call;
  if (on && S.mode === "remote") setMode("screen");
  $("#stage-msg").textContent = "";
  $("#callui").hidden = !on;
  clearInterval(S.callTimer);
  if (on) {
    S.callT0 = S.callT0 || Date.now();
    const tick = () => { const t = Math.floor((Date.now() - S.callT0) / 1000), p = (n) => String(n).padStart(2, "0"); $("#call-time").textContent = (t >= 3600 ? p(Math.floor(t / 3600)) + ":" : "") + p(Math.floor(t / 60) % 60) + ":" + p(t % 60); $("#call-state").textContent = S.rtc && S.rtc.connected ? "متصل" + (S.rtc.stats && S.rtc.stats.path ? (/relay/.test(S.rtc.stats.path) ? " · عبر وسيط" : " · مباشر") : "") : "جارٍ الاتصال..."; };
    tick(); S.callTimer = setInterval(tick, 1000);
    if (!S.autoVoice) { S.autoVoice = true; const w = setInterval(() => { if (!S.callMode) return clearInterval(w); if (S.rtc && S.rtc.connected) { clearInterval(w); if (!S.mic) toggleVoice(); } }, 500); }
  } else { S.callT0 = 0; S.autoVoice = false; }
  refreshButtons();
}
function setStatus(t) { S.statusText = t; renderStat(); }
function renderStat() {
  const st = S.rtc && S.rtc.stats ? S.rtc.stats : {};
  const p = [S.statusText];
  if (S.usingFallback) p.push("وضع احتياطي");
  else if (S.rtc && S.rtc.connected) {
    if (st.inW) p.push(`${st.inW}×${st.inH} ${Math.round(st.inFps || 0)}fps`);
    else p.push("بلا صورة بعد");
    p.push(`${(st.inCodec || "-").replace("video/", "")} ${Math.round((st.inBytes || 0) / 1024)}KB ${st.inFrames || 0}f${st.decoder ? " " + String(st.decoder).slice(0, 14) : ""}`);
    if (st.path) p.push(/relay/.test(st.path) ? "عبر وسيط" : "مباشر");
  }
  setMeta($("#stat"), p);
}
setInterval(renderStat, 2000);
setInterval(async () => { // safety number: both people should see the same digits
  const el = $("#call-safety"); let n = null;
  try { n = S.hubCall && S.rtc && S.rtc.connected ? await S.rtc.safetyNumber() : null; } catch (e) {}
  el.hidden = !n; if (n) el.textContent = "🔒 رمز الأمان " + n;
  const pill = $("#safety-pill"); if (pill) { pill.hidden = !n; if (n) pill.textContent = "🔒 " + n; }
}, 2000);

function sendToPeer(p) { if (S.rtc && S.rtc.send("ft", p)) return; if (S.hubCall && String(p.k).startsWith("ft-")) return; /* never relay a person's files through the hub */ if (S.sig) S.sig.send(p, true); }
function sendInput(p) { if (S.rtc && S.rtc.send("ctl", p)) return; if (S.sig) S.sig.send(p, false); }

function routePeer(m, ch) {
  if (!m || typeof m.k !== "string") return;
  const k = m.k;
  if (k === "chat") return chatReceive(m, ch);
  if (k === "rtc" || k === "rtc-meta") return onRtcSignal(m);
  if (k === "mode") return setCallMode(!!m.call);
  if (k === "frame") return drawFallback(m);
  if (k === "ft-files") return S.hubCall ? undefined : showRemoteFiles(m.files);
  if (k.startsWith("ft-")) return onFt(m);
  if (k === "call") return toast(m.on ? "الحاسوب شغّل " + (m.what === "video" ? "الكاميرا" : "الميكروفون") : "الطرف الآخر أنهى المكالمة");
  if (k === "bye") { toast("أنهى الحاسوب المشاركة"); endSession(false); }
}

// ---------------------------------------------------------------- WebRTC (same logic as the desktop app)
function makeRtc(gen) {
  return new RtcLink({ role: "controller", signal: S.sig, remoteGen: gen, onMessage: (m, ch) => routePeer(m, ch), onTrack: onRemoteTrack,
    onState: (c) => {
      if (c) {
        sendProfile(); S.usingFallback = false; $("#screen").hidden = false; $("#fallback").hidden = true;
        if (S.callCtx && !S.callCtx.startedAt) S.callCtx.startedAt = Date.now();
        if (S.pendingVideo) { S.pendingVideo = false; if (!S.cam) setTimeout(toggleVideo, 250); }
      } else if (S.sig && S.sig.peerUp && Date.now() - (S.netWarned || 0) > 9000) {
        S.netWarned = Date.now();
        toast("الاتصال ضعيف، جارٍ إعادة المحاولة تلقائياً…", 4000);
      }
      renderStat();
    } });
}
function onRtcSignal(m) {
  if (S.role === "host") { if (S.rtc && m.to === S.rtc.gen) S.rtc.handle(m); return; }
  if (!m.gen) return;
  if (!S.rtc || S.rtc.remoteGen !== m.gen) { if (S.rtc) S.rtc.close(); S.rtc = makeRtc(m.gen); reattachCall(); }
  S.rtc.handle(m);
}
function onRemoteTrack({ track, stream, kind }) {
  if (!S.remoteKinds.includes(kind)) S.remoteKinds.push(kind);
  if (kind === "screen") { watchVideo(); const v = $("#screen"); v.srcObject = stream; v.hidden = false; $("#fallback").hidden = true; $("#stage-msg").textContent = ""; v.play().catch(() => {}); }
  else if (track.kind === "audio") { const a = $("#audio-remote"); a.srcObject = stream; a.play().catch(() => {}); }
  else if (kind === "camera") {
    const v = $("#cam-remote"), c = $("#call-remote"); v.srcObject = c.srcObject = stream; v.hidden = c.hidden = false;
    track.onmute = () => (v.hidden = c.hidden = true); track.onunmute = () => (v.hidden = c.hidden = false); track.onended = track.onmute;
  }
}
let drawing = false;
function drawFallback(f) {
  if (S.rtc && S.rtc.connected && $("#screen").srcObject) return;
  if (drawing) return; drawing = true; S.usingFallback = true;
  const img = new Image();
  img.onload = () => { const c = $("#fallback"); c.width = f.w; c.height = f.h; c.getContext("2d").drawImage(img, 0, 0); drawing = false; c.hidden = false; $("#screen").hidden = true; $("#stage-msg").textContent = ""; };
  img.onerror = () => (drawing = false);
  img.src = "data:image/jpeg;base64," + f.jpg;
}

// A phone often cannot decode what a PC encodes (H.264 1080p) or cannot keep up on a weak link.
// 1) ask the PC for 720p and at most 2.5 Mbps  2) if no frame is decoded after a few seconds, ask for another codec.
function sendProfile() { sendToPeer({ k: "profile", maxH: 720, kbps: 2500 }); }
const CODEC_ORDER = ["VP8", "H264", "VP9"];
function watchVideo() {
  const rtc = S.rtc; let step = 0;
  clearInterval(S.watch);
  S.watch = setInterval(() => {
    if (S.rtc !== rtc) return clearInterval(S.watch);
    const st = rtc.stats || {};
    if (st.inFrames > 0) { clearInterval(S.watch); return; }       // frames are being decoded: all good
    if (!rtc.connected) return;
    if (++S.stall < 4) return;                                      // wait ~8 s (stats arrive every 2 s) before changing anything
    S.stall = 0;
    if (step >= CODEC_ORDER.length) { clearInterval(S.watch); return; }
    const name = CODEC_ORDER[step++];
    if (rtc.preferCodec(name)) { toast("لم تصل صورة، أجرّب ترميز " + name); rtc.restart(); }
  }, 2000);
}
S.stall = 0;

// ---------------------------------------------------------------- calls
async function reattachCall() { const m = S.mic, c = S.cam; S.mic = S.cam = false; if (m) await toggleVoice(); if (c) await toggleVideo(); }
async function toggleVoice() {
  if (!S.rtc) return toast("انتظر حتى يكتمل الاتصال");
  try {
    if (!S.mic) { const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); await S.rtc.addMedia("mic", st); S.mic = true; }
    else { await S.rtc.removeMedia("mic"); S.mic = false; }
    sendToPeer({ k: "call", what: "voice", on: S.mic });
  } catch (e) { toast("تعذّر تشغيل الميكروفون: " + e.message, 5000); }
  refreshButtons();
}
async function toggleVideo() {
  if (!S.rtc) return toast("انتظر حتى يكتمل الاتصال");
  try {
    if (!S.cam) {
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
      await S.rtc.addMedia("camera", st); S.cam = true; for (const id of ["#cam-local", "#call-local"]) { const v = $(id); v.srcObject = st; v.hidden = false; }
    } else { await S.rtc.removeMedia("camera"); S.cam = false; $("#cam-local").hidden = $("#call-local").hidden = true; }
    sendToPeer({ k: "call", what: "video", on: S.cam });
  } catch (e) { toast("تعذّر تشغيل الكاميرا: " + e.message, 5000); }
  refreshButtons();
}
function callAudio() { if (NATIVE && NATIVE.setCallAudio) NATIVE.setCallAudio(S.mic || S.cam); }
window.addEventListener("error", (e) => toast("خطأ: " + e.message, 6000));
window.addEventListener("unhandledrejection", (e) => toast("خطأ: " + (e.reason && e.reason.message || e.reason), 6000));
function refreshButtons() {
  callAudio();
  $("#c-mic").classList.toggle("on", S.mic); $("#c-cam").classList.toggle("on", S.cam); $("#c-files").classList.toggle("on", !$("#files").hidden);
  $("#b-voice").classList.toggle("on", S.mic); $("#b-video").classList.toggle("on", S.cam);
  $("#b-keys").classList.toggle("on", !$("#keys").hidden); $("#b-files").classList.toggle("on", !$("#files").hidden);
}

// ---------------------------------------------------------------- touch -> mouse
const stage = $("#stage"), zoomer = $("#zoomer");
function applyZoom() { const z = S.zoom; zoomer.style.transform = `translate(${z.x}px,${z.y}px) scale(${z.s})`; }
function resetZoom() { S.zoom = { s: 1, x: 0, y: 0 }; applyZoom(); }
function clampPan() {
  const r = stage.getBoundingClientRect(), z = S.zoom;
  z.x = Math.min(0, Math.max(r.width - r.width * z.s, z.x)); z.y = Math.min(0, Math.max(r.height - r.height * z.s, z.y));
}
function remoteEl() { return $("#screen").hidden ? $("#fallback") : $("#screen"); }
function toRemote(cx, cy) { // client point -> normalised point inside the picture (letterbox and zoom aware), or null
  const el = remoteEl(), r = el.getBoundingClientRect();
  const iw = el.videoWidth || el.width, ih = el.videoHeight || el.height;
  if (!iw || !ih) return null;
  const s = Math.min(r.width / iw, r.height / ih), w = iw * s, h = ih * s;
  const x = (cx - r.left - (r.width - w) / 2) / w, y = (cy - r.top - (r.height - h) / 2) / h;
  return x < 0 || y < 0 || x > 1 || y > 1 ? null : { x, y };
}
const dot = $("#touch-dot");
function showDot(cx, cy) { const r = stage.getBoundingClientRect(); dot.style.left = cx - r.left + "px"; dot.style.top = cy - r.top + "px"; dot.hidden = false; clearTimeout(dot._h); dot._h = setTimeout(() => (dot.hidden = true), 350); }
function mouse(type, p, extra) { if (p) sendInput({ k: "mouse", type, ...p, ...extra }); }

const G = { mode: "none", sx: 0, sy: 0, lx: 0, ly: 0, t0: 0, moved: false, longTimer: null, lastTap: 0, pinch: null, scrollY: 0, dragging: false };
const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const mid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

stage.addEventListener("touchstart", (e) => {
  e.preventDefault();
  if (e.touches.length === 1) {
    const t = e.touches[0];
    Object.assign(G, { mode: "one", sx: t.clientX, sy: t.clientY, lx: t.clientX, ly: t.clientY, t0: Date.now(), moved: false, dragging: false });
    clearTimeout(G.longTimer);
    G.longTimer = setTimeout(() => { // long press = right click
      if (G.mode === "one" && !G.moved) { const p = toRemote(G.sx, G.sy); if (p) { mouse("move", p); mouse("down", p, { button: 2 }); mouse("up", p, { button: 2 }); showDot(G.sx, G.sy); if (NATIVE) NATIVE.vibrate(30); } G.mode = "done"; }
    }, 480);
  } else if (e.touches.length === 2) {
    clearTimeout(G.longTimer);
    if (G.dragging) { const p = toRemote(G.lx, G.ly); mouse("up", p, { button: 0 }); G.dragging = false; }
    const a = e.touches[0], b = e.touches[1], m = mid(a, b);
    G.mode = "two"; G.pinch = { d: dist(a, b), s: S.zoom.s, mx: m.x, my: m.y }; G.scrollY = m.y; G.moved = false;
  }
}, { passive: false });

stage.addEventListener("touchmove", (e) => {
  e.preventDefault();
  if (G.mode === "one" && e.touches.length === 1) {
    const t = e.touches[0];
    if (!G.moved && Math.hypot(t.clientX - G.sx, t.clientY - G.sy) > 12) {
      G.moved = true; clearTimeout(G.longTimer);
      const p = toRemote(G.sx, G.sy); if (p) { mouse("move", p); mouse("down", p, { button: 0 }); G.dragging = true; }
    }
    if (G.dragging) { const p = toRemote(t.clientX, t.clientY); if (p) mouse("move", p); }
    G.lx = t.clientX; G.ly = t.clientY;
  } else if (G.mode === "two" && e.touches.length === 2) {
    const a = e.touches[0], b = e.touches[1], m = mid(a, b), d = dist(a, b);
    const ratio = d / G.pinch.d;
    if (Math.abs(ratio - 1) > 0.04 || S.zoom.s > 1.01) { // pinch zoom / pan the local view
      const old = S.zoom.s, ns = Math.min(4, Math.max(1, G.pinch.s * ratio)), r = stage.getBoundingClientRect();
      const px = m.x - r.left, py = m.y - r.top;
      S.zoom.x = px - (px - S.zoom.x) * (ns / old); S.zoom.y = py - (py - S.zoom.y) * (ns / old); S.zoom.s = ns;
      clampPan(); applyZoom(); G.moved = true;
    }
    if (S.zoom.s <= 1.01 && Math.abs(ratio - 1) <= 0.04) { // two-finger drag = scroll the remote window
      const dy = m.y - G.scrollY;
      if (Math.abs(dy) > 14) { const p = toRemote(m.x, m.y); sendInput({ k: "mouse", type: "wheel", dy: -dy / 40, ...(p || {}) }); G.scrollY = m.y; G.moved = true; }
    }
  }
}, { passive: false });

stage.addEventListener("touchend", (e) => {
  e.preventDefault();
  clearTimeout(G.longTimer);
  if (G.mode === "one") {
    if (G.dragging) { const p = toRemote(G.lx, G.ly); mouse("up", p, { button: 0 }); G.dragging = false; }
    else if (!G.moved && Date.now() - G.t0 < 450) { // tap = left click
      const p = toRemote(G.sx, G.sy);
      if (p) { mouse("move", p); mouse("down", p, { button: 0 }); mouse("up", p, { button: 0 }); showDot(G.sx, G.sy); }
    }
  }
  if (e.touches.length === 0) G.mode = "none";
}, { passive: false });
stage.addEventListener("touchcancel", () => { clearTimeout(G.longTimer); if (G.dragging) { const p = toRemote(G.lx, G.ly); mouse("up", p, { button: 0 }); G.dragging = false; } G.mode = "none"; });

// ---------------------------------------------------------------- keyboard
const kb = $("#kb"), SENT = "​"; // the field always holds one invisible character so Backspace has something to delete
const modFlags = () => ({ ctrl: S.mods.has("Control"), alt: S.mods.has("Alt"), meta: S.mods.has("Meta") });
function keyTap(key, flags) { sendInput({ k: "key", key, down: true, ...(flags || {}) }); sendInput({ k: "key", key, down: false, ...(flags || {}) }); }
function resetKb() { kb.value = SENT; try { kb.setSelectionRange(1, 1); } catch (e) {} }
kb.addEventListener("input", (e) => {
  const v = kb.value;
  if (v.length < SENT.length || (v.length === 0)) keyTap("Backspace");
  else { const typed = v.replace(/​/g, ""); for (const ch of typed) keyTap(ch, modFlags()); }
  resetKb();
});
kb.addEventListener("keydown", (e) => { // keys the soft keyboard reports reliably
  if (["Enter", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Delete"].includes(e.key)) { e.preventDefault(); keyTap(e.key, modFlags()); }
  else if (e.key === "Backspace" && kb.value.length === 0) { e.preventDefault(); keyTap("Backspace"); resetKb(); }
});
kb.addEventListener("blur", () => $("#b-kbd").classList.remove("on"));
kb.addEventListener("focus", () => { $("#b-kbd").classList.add("on"); resetKb(); });
$("#b-kbd").onclick = () => { if (document.activeElement === kb) kb.blur(); else kb.focus(); };

for (const b of document.querySelectorAll("#keys [data-k]")) b.onclick = () => keyTap(b.dataset.k, modFlags());
for (const b of document.querySelectorAll("#keys [data-mod]")) b.onclick = () => {
  const m = b.dataset.mod, on = !S.mods.has(m);
  on ? S.mods.add(m) : S.mods.delete(m); b.classList.toggle("on", on);
  sendInput({ k: "key", key: m, down: on });
};
function runCombo(combo) {
  const parts = combo.split("+"), key = parts.pop();
  const names = { ctrl: "Control", alt: "Alt", shift: "Shift", win: "Meta" };
  const mods = parts.map((p) => names[p]);
  mods.forEach((m) => sendInput({ k: "key", key: m, down: true }));
  keyTap(key);
  mods.slice().reverse().forEach((m) => sendInput({ k: "key", key: m, down: false }));
}
for (const b of document.querySelectorAll("#keys [data-combo]")) b.onclick = () => runCombo(b.dataset.combo);
$("#b-keys").onclick = () => { $("#keys").hidden = !$("#keys").hidden; refreshButtons(); };
$("#b-zoom").onclick = resetZoom;
$("#b-rot").onclick = () => { if (NATIVE && NATIVE.toggleLandscape) NATIVE.toggleLandscape(); else toast("التدوير متاح داخل تطبيق أندرويد"); };
$("#c-mic").onclick = toggleVoice; $("#c-cam").onclick = toggleVideo; $("#c-files").onclick = () => { $("#files").hidden = !$("#files").hidden; refreshButtons(); };
$("#c-end").onclick = () => hangup();
$("#b-voice").onclick = toggleVoice;
$("#b-video").onclick = toggleVideo;
$("#b-end").onclick = () => (S.hubCall ? hangup() : (S.sig && S.sig.send({ k: "bye-controller" }, true), endSession(false)));
$("#b-chat").onclick = () => chatToggle(); $("#c-chat").onclick = () => chatToggle(); $("#chat-close").onclick = () => chatToggle(false);
$("#msg-form").onsubmit = (e) => { e.preventDefault(); msgSendFromView(); };
$("#msg-clear").onclick = async () => { if (await ask("حذف كل المحادثات من هذا الجهاز نهائياً؟")) { chatStore.clear(); S.msgKey = null; $("#chats").hidden = true; chatReset(false); renderMsgList(); renderMsgBadge(); toast("حُذفت كل المحادثات"); } };
setTimeout(() => { renderMsgList(); renderMsgBadge(); }, 0);   // the chat block further down defines the store
$("#chat-form").onsubmit = (e) => { e.preventDefault(); const i = $("#chat-input"); if (chatSend(i.value)) i.value = ""; };
$("#b-files").onclick = () => { $("#files").hidden = !$("#files").hidden; refreshButtons(); };

// ---------------------------------------------------------------- files
function showRemoteFiles(files) {
  const box = $("#f-remote"); box.textContent = files.length ? "" : "مجلد المشاركة في الحاسوب فارغ";
  for (const f of files) { const b = document.createElement("button"); b.textContent = `${f.name} (${fmtBytes(f.size)})`; b.onclick = () => { S.wanted.add(f.name); sendToPeer({ k: "ft-get", name: f.name }); toast("بدأ التنزيل"); }; box.appendChild(b); }
}
const prog = {};
function renderTransfers() {
  const box = $("#f-transfers"); box.textContent = "";
  for (const t of Object.values(prog).slice(-5)) {
    const pct = t.size ? Math.floor((t.done / t.size) * 100) : 100;
    const d = document.createElement("div"); d.className = "item" + (t.state === "done" ? " done" : "");
    d.innerHTML = `<div class="n"></div><div class="bar"><i style="width:${pct}%"></i></div><div class="m"></div>`;
    d.querySelector(".n").textContent = (t.dir === "in" ? "⬇ " : "⬆ ") + t.name;
    setMeta(d.querySelector(".m"), [`${fmtBytes(t.done)} / ${fmtBytes(t.size)}`, t.state === "done" ? (t.dir === "in" && t.where ? "حُفظ في " + t.where : "اكتمل") : t.state === "failed" ? "فشل" : pct + "%"]);
    box.appendChild(d);
  }
}
// download sink: native Downloads folder when running inside the app, otherwise a browser download
function openSink(m) {
  const id = NATIVE ? NATIVE.beginDownload(m.name) : null;
  const s = { written: 0, parts: [], write(_o, u8) { if (NATIVE) { NATIVE.writeChunk(id, PLFT.b64enc(u8)); } else s.parts.push(u8); s.written += u8.length; },
    finish() { let where = ""; if (NATIVE) where = NATIVE.finishDownload(id) || "التنزيلات"; else { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(s.parts)); a.download = m.name; a.click(); where = "التنزيلات"; }
      prog["in" + m.id] = { dir: "in", name: m.name, done: m.size, size: m.size, state: "done", where }; renderTransfers(); playNotify(); toast("تم تنزيل " + m.name); } };
  return s;
}
const receiver = new PLFT.Receiver((p) => sendToPeer(p), openSink, (id, name, done, size) => { prog["in" + id] = { dir: "in", name, done, size, state: "active" }; if (S.sessionStart) S.sessionTx.add("in" + id); renderTransfers(); });
const senders = new Map();
function onFt(m) {
  const k = m.k;
  if (k === "ft-offer") playNotify();
  if (k === "ft-offer" && S.hubCall && !S.okIds.has(m.id)) { // a call with a person: every incoming file needs a yes
    ask("يريد " + (S.callCtx ? PLHub.data.nameOf(S.callCtx.peer) || PLHub.fmt(S.callCtx.peer) : "الطرف الآخر") + " إرسال ملف: " + m.name + " (" + fmtBytes(m.size) + "). قبوله؟").then((yes) => {
      if (yes) { S.okIds.add(m.id); receiver.onMsg(m); } else sendToPeer({ k: "ft-reject", id: m.id, reason: "declined" });
    });
    return;
  }
  if (k === "ft-offer") { // only files this phone asked for
    if (!S.okIds.has(m.id)) { if (S.wanted.has(m.name)) S.okIds.add(m.id); else { sendToPeer({ k: "ft-reject", id: m.id, reason: "not requested" }); return toast("رُفض ملف لم تطلبه: " + m.name); } }
    return receiver.onMsg(m);
  }
  if (k === "ft-chunk") return receiver.onMsg(m);
  const s = senders.get(m.id); if (s) s.onMsg(m);
}
function sendFtResume() { for (const s of senders.values()) s.offer(); }
async function sha1hex(t) { const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(t)); return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16); }
$("#f-upload").onclick = () => $("#f-input").click();
$("#f-input").onchange = async (e) => {
  for (const file of e.target.files) {
    const id = await sha1hex(file.name + "|" + file.size + "|" + file.lastModified);
    const s = new PLFT.Sender((p) => sendToPeer(p), { id, name: file.name, size: file.size, read: async (o, l) => new Uint8Array(await file.slice(o, o + l).arrayBuffer()) },
      (a, b) => { prog["out" + id] = { dir: "out", name: file.name, done: a, size: b, state: a >= b ? "done" : "active" }; if (S.sessionStart) S.sessionTx.add("out" + id); renderTransfers(); });
    senders.set(id, s); s.finished.then(() => toast("تم رفع " + file.name), (err) => toast("فشل الرفع: " + err.message)); s.offer();
  }
  e.target.value = "";
};
$("#f-list").onclick = () => sendToPeer({ k: "ft-list" });
$("#f-close").onclick = () => { $("#files").hidden = true; refreshButtons(); };

// ---------------------------------------------------------------- QR scanner
async function startScan() {
  show("scanner");
  try {
    S.scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } });
    const v = $("#scan-video"); v.srcObject = S.scanStream; await v.play(); S.scanning = true;
    const c = $("#scan-canvas"), g = c.getContext("2d", { willReadFrequently: true });
    const tick = () => {
      if (!S.scanning) return;
      if (v.videoWidth) { const w = 640, h = Math.round((v.videoHeight / v.videoWidth) * w); c.width = w; c.height = h; g.drawImage(v, 0, 0, w, h);
        const r = jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "attemptBoth" });
        if (r) {
          const data = r.data;
          if (/PLC1\./.test(data)) {
            try {
              const c = PLHub.parseContact(data); PLHub.data.addContact(c.id, c.name || PLHub.fmt(c.id));
              stopScan(); show("home"); showTab("people"); renderContacts(); toast("أُضيفت " + (c.name || PLHub.fmt(c.id)));
            } catch (e) { toast("بطاقة غير صالحة", 3000, "err"); }
            return;
          }
          if (/PLA[12]\./.test(data)) { stopScan(); show("home"); doRestore(data); return; }
          if (/PLH1\./.test(data)) {
            stopScan(); const hub = data.slice(5); PLHub.data.setHubUrl(hub);
            $("#server-input").value = hub; $("#server-row").hidden = true; show("home"); showSetup(); toast("تم ضبط عنوان الخادم"); return;
          }
          if (/PL1\./.test(data) && S.scanFor !== "contact" && S.scanFor !== "restore") {
            stopScan(); show("home"); showTab("support"); connect(data); return;
          }
        } }
      setTimeout(tick, 120);
    };
    tick();
  } catch (e) { stopScan(); show("home"); $("#home-msg").textContent = "تعذّر تشغيل الكاميرا: " + e.message; }
}
function stopScan() { S.scanning = false; if (S.scanStream) { S.scanStream.getTracks().forEach((t) => t.stop()); S.scanStream = null; } }
$("#scan").onclick = () => { S.scanFor = "support"; startScan(); };
$("#scan-cancel").onclick = () => { S.scanFor = null; stopScan(); show("home"); };

// ---------------------------------------------------------------- home
function renderRecent() { const r = recent(); $("#recent").hidden = !r; if (r) { try { $("#recent-go").textContent = "إعادة الاتصال بآخر جهاز (" + new Date(r.at).toLocaleTimeString("ar") + ")"; $("#recent-go").onclick = () => connect(r.code); } catch (e) {} } }
$("#go").onclick = () => connect($("#code").value);
$("#paste").onclick = async () => {
  let t = ""; try { t = NATIVE ? NATIVE.readClipboard() : await navigator.clipboard.readText(); } catch (e) {}
  if (!t) return toast("الحافظة فارغة");
  $("#code").value = t; if (/PL1\./.test(t)) connect(t);
};
// Android back button: close panels first, then leave the session
window.onBackPressed = () => {
  if (!$("#pinbox").hidden) { $("#pinbox")._cancel && $("#pinbox")._cancel(); return true; }
  if (!$("#textbox").hidden) { $("#textbox")._cancel && $("#textbox")._cancel(); return true; }
  if (!$("#codebox").hidden) { $("#codebox")._cancel && $("#codebox")._cancel(); return true; }
  if (!$("#scanner").hidden) { stopScan(); S.scanFor = null; show("home"); return true; }
  if (!$("#session").hidden) {
    if (!$("#files").hidden) { $("#files").hidden = true; refreshButtons(); return true; }
    if (!$("#keys").hidden) { $("#keys").hidden = true; refreshButtons(); return true; }
    if (document.activeElement === kb) { kb.blur(); return true; }
    if (S.hubCall) hangup(); else endSession(false); return true;
  }
  return false;
};

// ---------------------------------------------------------------- chat and messenger
// In a call a message goes peer to peer over the WebRTC data channel; otherwise it is encrypted on this device and left in the hub's
// mailbox until the other side collects it (the hub only ever holds ciphertext). Everything is archived on this device only.
const chatStore = PLChat.store(localStorage);
let chatOut = PLChat.limiter(8, 10000), chatIn = PLChat.limiter(30, 10000);   // fresh limits per session (see chatReset)
S.chatId = null; S.chatUnread = 0; S.chatSince = 0; S.msgKey = null;
function chatConv() {
  if (!S.chatId || !chatStore.get(S.chatId)) {
    S.chatSince = S.sessionStart || Date.now();
    S.chatId = chatStore.create({
      peer: S.callCtx ? (PLHub.data.nameOf(S.callCtx.peer) || PLHub.fmt(S.callCtx.peer)) : "الحاسوب",
      peerId: S.callCtx ? S.callCtx.peer : "", kind: S.hubCall ? "call" : "support" });
  }
  return S.chatId;
}
const chatClock = (t) => new Date(t).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" });
function chatWhen(t) { return new Date(t).toLocaleString("ar", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); }
function cel(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const CHAT_MARK = { sending: " …", sent: " ✓", delivered: " ✓✓", failed: " ✗ لم تُرسل · اضغط للإعادة" };
function chatBubble(m, convId) {
  const b = cel("div", "bubble" + (m.me ? " me" : "") + (m.st === "failed" ? " failed" : ""), m.text);
  b.append(cel("time", null, chatClock(m.at) + (m.me && m.st ? CHAT_MARK[m.st] || "" : "")));
  if (m.st === "failed" && m.mid && convId) b.onclick = () => PLM.retry(convId, m.mid);
  return b;
}
function chatFill(box, msgs, emptyText, convId) {
  box.textContent = "";
  if (!msgs.length) box.append(cel("div", "chat-empty", emptyText || "لا رسائل بعد. اكتب أو اختر رداً سريعاً."));
  for (const m of msgs) box.append(chatBubble(m, convId));
  box.scrollTop = box.scrollHeight;
}
function chatBadges() {
  for (const id of ["#chat-badge", "#c-chat-badge"]) { const b = $(id); if (b) { b.hidden = !S.chatUnread; b.textContent = S.chatUnread > 9 ? "9+" : String(S.chatUnread); } }
}
function chatToggle(force) {
  const p = $("#chat"); const on = force == null ? p.hidden : force;
  p.hidden = !on;
  if (on) { S.chatUnread = 0; chatBadges(); const c = S.chatId && chatStore.get(S.chatId); chatFill($("#chat-log"), c ? c.msgs : [], null, S.chatId); if (c) { chatStore.markRead(c.id); renderMsgBadge(); } }
}
function chatPush(me, text) {
  const open = !$("#chat").hidden;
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
  if ($("#chat").hidden) { try { playNotify(); } catch (e) {} toast("رسالة جديدة: " + (text.length > 40 ? text.slice(0, 40) + "…" : text), 2500); }
}
// Wipes the live chat UI; `discard` also forgets what was said in this session (panic). Older history with the same person stays.
function chatReset(discard) {
  if (discard && S.chatId) chatStore.dropSince(S.chatId, S.chatSince || 0);
  if (discard) { S.msgKey = null; $("#chats").hidden = true; renderMsgList(); }
  S.chatId = null; S.chatUnread = 0; chatBadges(); chatOut = PLChat.limiter(8, 10000); chatIn = PLChat.limiter(30, 10000);
  $("#chat-log").textContent = ""; $("#chat-input").value = ""; $("#chat").hidden = true; renderMsgBadge();
}

// ---- messenger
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
  $("#msg-empty").hidden = rows.length > 0; $("#msg-clear").hidden = !chatStore.count();
  for (const r of rows) {
    const c = msgConvOf(r), last = c && c.msgs[c.msgs.length - 1];
    const b = cel("button", "conv"); b.dataset.key = r.key;
    const top = cel("div", "top"); top.append(cel("strong", null, r.name), cel("span", "muted small", c ? chatWhen(c.last || c.at) : ""));
    b.append(top, cel("div", "prev", last ? (last.me ? "أنت: " : "") + last.text : "ابدأ محادثة"));
    const avatar = cel("span", "avatar sm"); paintAvatar(avatar, r.name, r.peerId || r.key);
    const content = cel("div", "conv-content");
    content.append(top, b.querySelector(".prev"));
    b.append(avatar, content);
    const u = c ? c.unread || 0 : 0;
    if (u) b.append(cel("b", "chat-badge unread", u > 9 ? "9+" : String(u)));
    b.onclick = () => openThread(r.key);
    box.append(b);
  }
}
function msgViewing(convId) { const c = msgConvOf(msgRow(S.msgKey)); return !$("#chats").hidden && !!c && c.id === convId; }
// One conversation as chat bubbles; `stats` (after a session) adds the session summary on top.
function openThread(key, stats) {
  const row = msgRow(key); if (!row) return;
  S.msgKey = key;
  const c = msgConvOf(row);
  $("#chats").hidden = false;
  $("#chats-title").textContent = stats ? (stats.kind === "call" ? "انتهت المكالمة" : "انتهت جلسة الدعم") : row.name;
  const body = $("#chats-body"); body.textContent = "";
  if (stats) {
    const sum = cel("div", "chat-sum"); const add = (l, v) => { const s = cel("span", null, l + ": "); s.append(cel("strong", null, v)); sum.append(s); };
    add("النوع", stats.kind === "call" ? "مكالمة" : "دعم عن بُعد"); add("المدة", fmtDuration(stats.secs));
    add("الملفات", stats.files ? String(stats.files) : "لا ملفات"); add("الاتصال", stats.relay ? "عبر وسيط TURN" : "مباشر");
    body.append(sum);
  }
  $("#msg-safety").textContent = "";
  const log = cel("div", "chat-log"); body.append(log);
  chatFill(log, c ? c.msgs : [], stats ? "لا رسائل في هذه الجلسة." : "لا رسائل بعد. اكتب أو اختر رداً سريعاً.", c && c.id);
  if (c) { chatStore.markRead(c.id); renderMsgBadge(); renderMsgList(); }
  $("#msg-form").hidden = !row.peerId;
  $("#chats-call").hidden = $("#chats-video").hidden = !row.peerId;
  const ring = (video) => { $("#chats").hidden = true; S.msgKey = null; dial(row.peerId, video); };
  $("#chats-call").onclick = () => ring(false); $("#chats-video").onclick = () => ring(true);
  const del = $("#chats-clear"); del.hidden = !c; del.textContent = "حذف";
  del.onclick = async () => { if (await ask("حذف هذه المحادثة من هذا الجهاز؟")) { chatStore.remove(c.id); if (S.chatId === c.id) chatReset(false); $("#chats").hidden = true; S.msgKey = null; renderMsgList(); renderMsgBadge(); toast("حُذفت المحادثة"); } };
  $("#chats-back").onclick = () => { $("#chats").hidden = true; S.msgKey = null; renderMsgList(); };
  if (row.peerId && H.c && H.c.ready) PLM.safety(row.peerId).then((n) => { const e = $("#msg-safety"); if (n && S.msgKey === key && e) e.textContent = "🔒 رمز الأمان " + n; }).catch(() => {});
}
function msgChanged(convId) {
  renderMsgBadge(); renderMsgList();
  if (msgViewing(convId)) { const c = chatStore.get(convId); chatFill($("#chats-body .chat-log"), c.msgs, null, convId); chatStore.markRead(convId); renderMsgBadge(); }
  const live = convId === S.chatId && chatStore.get(convId); if (live && !$("#chat").hidden) { chatFill($("#chat-log"), live.msgs, null, convId); chatStore.markRead(convId); }
}
function msgIncoming(convId, from, text) {
  if (msgViewing(convId) || (convId === S.chatId && !$("#chat").hidden)) return;
  try { playNotify(); } catch (e) {}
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
}

// ---------------------------------------------------------------- in-page yes/no (the Android WebView has no native confirm())
function ask(text) {
  return new Promise((res) => {
    $("#ask-text").textContent = text; $("#ask").hidden = false;
    const done = (v) => { $("#ask").hidden = true; res(v); };
    $("#ask-yes").onclick = () => done(true); $("#ask-no").onclick = () => done(false);
  });
}

// ---------------------------------------------------------------- hub: account, contacts, calls
const H = { c: null, pendingAdd: null, incoming: null, ring: null };
const callWords = { unknown: "هذا الرقم غير موجود", offline: "غير متصل الآن", busy: "مشغول في مكالمة", blocked: "تعذّر الاتصال", limited: "محاولات كثيرة، انتظر قليلاً",
  rejected: "رفض المكالمة", missed: "لم يرد", cancelled: "أُلغيت المكالمة", ended: "انتهت المكالمة" };
function startClassicRing() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)(); const g = ctx.createGain(); g.gain.value = 0.15; g.connect(ctx.destination);
    const o = ctx.createOscillator(); o.type = "sine"; o.connect(g); o.start();
    let on = true; H.ring.a = setInterval(() => { o.frequency.value = on ? 660 : 880; on = !on; }, 450); H.ring.ctx = ctx; H.ring.o = o;
  } catch (e) { /* no audio: fine */ }
}
let notifyAudio = null, notifyAt = 0;
function playNotify(force = false) {
  const p = PLHub.data.prefs();
  if (!p.notify || p.notifytone === "silent") return;
  const now = Date.now();
  if (!force && now - notifyAt < 1100) return;
  notifyAt = now;
  const src = p.notifytone === "gentle" ? "notify_gentle.mp3" : "notify_persistlink.mp3";
  try {
    if (notifyAudio) { notifyAudio.pause(); notifyAudio.currentTime = 0; }
    notifyAudio = new Audio(src); notifyAudio.volume = 0.9;
    const play = notifyAudio.play();
    if (play && play.catch) play.catch(() => {});
    setTimeout(() => { try { if (notifyAudio) { notifyAudio.pause(); notifyAudio.currentTime = 0; } } catch (e) {} }, 4500);
  } catch (e) {}
}
let previewAudio = null;
function stopPreview() { if (previewAudio) { try { previewAudio.pause(); previewAudio.currentTime = 0; } catch (e) {} previewAudio = null; } }
function previewRingtone() {
  stopPreview();
  const tone = $("#set-ringtone").value || "persistlink";
  if (tone === "classic") return toast("النغمة الكلاسيكية تعمل عند المكالمة", 3000);
  const src = tone === "reach" ? "ring_reach.mp3" : "ring_persistlink.mp3";
  try {
    previewAudio = new Audio(src); previewAudio.volume = 0.9;
    previewAudio.play().catch(() => toast("تعذّر تشغيل المعاينة", 3000, "err"));
    setTimeout(stopPreview, 6500);
  } catch (e) { toast("تعذّر تشغيل المعاينة", 3000, "err"); }
}
function startRing() {
  stopPreview();
  stopRing();
  if (!PLHub.data.prefs().ring) return;
  const buzz = () => { if (NATIVE) NATIVE.vibrate(600); };
  buzz(); H.ring = { t: setInterval(buzz, 1500) };
  const tone = PLHub.data.prefs().ringtone || "persistlink";
  if (tone === "classic") return startClassicRing();
  const src = tone === "reach" ? "ring_reach.mp3" : "ring_persistlink.mp3";
  try {
    const audio = new Audio(src);
    audio.loop = true; audio.volume = 0.9;
    H.ring.audio = audio;
    const p = audio.play();
    if (p && p.catch) p.catch(() => { if (H.ring) H.ring.audio = null; startClassicRing(); });
  } catch (e) { H.ring.audio = null; startClassicRing(); }
}
function stopRing() {
  const r = H.ring; if (!r) return;
  clearInterval(r.t); clearInterval(r.a);
  try { if (r.o) r.o.stop(); if (r.ctx) r.ctx.close(); } catch (e) {}
  try { if (r.audio) { r.audio.pause(); r.audio.currentTime = 0; } } catch (e) {}
  H.ring = null;
}

function netState(st) {
  const dot = $("#net-dot"); if (dot) dot.className = "net-dot " + (st === "online" ? "online" : st === "error" || st === "badaccount" ? "error" : "");
  $("#me-state").textContent = { online: "متصل وجاهز", offline: "غير متصل، إعادة المحاولة…", error: "تعذّر الوصول إلى الخادم", badaccount: "الحساب غير صالح" }[st] || st || "";
}
function applySimple() {
  const on = !!PLHub.data.prefs().simple;
  document.body.classList.toggle("simple", on);
  if ($("#pref-simple")) $("#pref-simple").checked = on;
  if ($("#pref-theme")) $("#pref-theme").value = PLHub.data.prefs().theme || "dark";
}
function renderAccount() {
  const a = PLHub.data.account();
  const name = a ? (a.name || "مستخدم") : "بدون حساب";
  const num = a ? PLHub.fmt(a.id) : "أنشئ حساباً للمكالمات";
  [["#me-name", name], ["#settings-name", name]].forEach(([s, v]) => { const e = $(s); if (e) e.textContent = v; });
  [["#me-id", num], ["#settings-number", num]].forEach(([s, v]) => { const e = $(s); if (e) e.textContent = v; });
  paintAvatar($("#me-avatar"), name, a && a.id); paintAvatar($("#settings-avatar"), name, a && a.id);
  if (a) { $("#set-name").value = a.name || ""; $("#me-backup").value = PLHub.backupCode(); }
  if ($("#set-phone")) $("#set-phone").value = PLHub.data.profilePhone();
  const url = PLHub.data.hubUrl();
  if ($("#server-state")) $("#server-state").textContent = url || "غير محدد";
  if ($("#my-code")) $("#my-code").textContent = a ? PLHub.contactCode() : "أنشئ حساباً أولاً";
  renderMyQr();
}
function renderMyQr() {
  const box = $("#my-qr"); if (!box) return;
  const code = PLHub.data.account() ? PLHub.contactCode() : "";
  if (!code) { box.innerHTML = '<span class="muted small">أنشئ حساباً لعرض الرمز</span>'; return; }
  try {
    const qr = qrcode(0, "M"); qr.addData(code); qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 1, scalable: true });
    const svg = box.querySelector("svg"); if (svg) { svg.style.width = "150px"; svg.style.height = "150px"; }
  } catch (e) { box.innerHTML = '<span class="muted small">تعذّر عرض QR</span>'; }
}
function renderQuick() {
  const box = $("#quick-contacts"); if (!box) return;
  box.textContent = "";
  const list = PLHub.data.contacts().slice(0, 6);
  if (!list.length) {
    const b = document.createElement("button"); b.className = "quick-person add";
    b.innerHTML = '<span class="avatar"><svg class="i"><use href="#i-user-plus"/></svg></span><span class="nm">أضف جهة</span>';
    b.onclick = () => showTab("people"); box.append(b); return;
  }
  for (const ct of list) {
    const b = document.createElement("button"); b.className = "quick-person";
    const av = document.createElement("span"); av.className = "avatar"; paintAvatar(av, ct.name, ct.id);
    const nm = document.createElement("span"); nm.className = "nm"; nm.textContent = ct.name;
    b.append(av, nm); b.onclick = () => dial(ct.id); box.append(b);
  }
}
function renderLog() {
  const lb = $("#calllog"); if (!lb) return;
  lb.textContent = "";
  const log = PLHub.data.log();
  if (!log.length) { const e = document.createElement("div"); e.className = "empty"; e.textContent = "لا مكالمات بعد. ابدأ من جهة اتصال."; lb.append(e); return; }
  const lab = { in: "واردة", out: "صادرة", missed: "فائتة" };
  for (const e of log.slice(0, 12)) {
    const d = document.createElement("div"); d.className = "item";
    const av = document.createElement("span"); av.className = "avatar call-icon " + e.dir;
    av.innerHTML = '<svg class="i"><use href="#i-phone"/></svg>';
    const g = document.createElement("div"); g.className = "grow";
    const t = document.createElement("div"); t.className = "title"; t.textContent = PLHub.data.nameOf(e.id) || e.name || PLHub.fmt(e.id);
    const s = document.createElement("div"); s.className = "sub"; s.textContent = `${lab[e.dir] || ""} · ${timeAgo(e.ts)}${e.duration ? " · " + fmtDuration(e.duration) : ""}`;
    g.append(t, s);
    const phone = document.createElement("button"); phone.className = "icon-btn"; phone.innerHTML = '<svg class="i"><use href="#i-phone"/></svg>';
    phone.onclick = () => dial(e.id);
    d.append(av, g, phone); d.onclick = (ev) => { if (ev.target !== phone) dial(e.id); };
    lb.append(d);
  }
}
function renderContacts() {
  const box = $("#contacts"); if (!box) return;
  const q = ($("#contact-search") && $("#contact-search").value || "").trim().toLowerCase();
  const all = PLHub.data.contacts();
  const list = all.filter((c) => !q || c.name.toLowerCase().includes(q) || PLHub.fmt(c.id).includes(q) || c.id.includes(q));
  box.textContent = "";
  if ($("#contact-count")) $("#contact-count").textContent = String(all.length);
  if (!all.length) { const e = document.createElement("div"); e.className = "empty"; e.textContent = "لا توجد جهات اتصال بعد. أضف رقماً أو امسح بطاقة QR."; box.append(e); }
  for (const ct of list) {
    const d = document.createElement("div"); d.className = "ct";
    const av = document.createElement("span"); av.className = "avatar sm"; paintAvatar(av, ct.name, ct.id);
    const n = document.createElement("div"); n.className = "nm"; n.textContent = ct.name;
    const s = document.createElement("small"); s.textContent = PLHub.fmt(ct.id); n.append(s);
    const message = document.createElement("button"); message.className = "ghost"; message.textContent = "رسالة"; message.onclick = () => openThread(ct.id);
    const call = document.createElement("button"); call.className = "primary"; call.textContent = "اتصال"; call.onclick = () => dial(ct.id);
    const vid = document.createElement("button"); vid.className = "ghost"; vid.textContent = "فيديو"; vid.onclick = () => dial(ct.id, true);
    const del = document.createElement("button"); del.className = "ghost"; del.textContent = "⋯";
    del.onclick = () => ask("حذف " + ct.name + " من جهات الاتصال؟").then((y) => { if (y) { PLHub.data.removeContact(ct.id); renderContacts(); renderQuick(); } });
    d.append(av, n, message, call, vid, del); box.append(d);
  }
  renderQuick(); renderLog();
}
function hubInit() {
  const url = PLHub.data.hubUrl(), acct = PLHub.data.account();
  const skipped = localStorage.getItem("pl_skipped") === "1";
  $("#hub-url").value = url;
  $("#server-input").value = url;
  $("#server-row").hidden = !!url;
  $("#acct-setup").hidden = !!(acct) || (skipped && !url);
  $("#acct-main").hidden = !acct && !(skipped && url);
  const prefs = PLHub.data.prefs();
  if ($("#pref-unknown")) $("#pref-unknown").checked = prefs.allowUnknown !== false;
  if ($("#pref-ring")) $("#pref-ring").checked = prefs.ring !== false;
  if ($("#set-ringtone")) $("#set-ringtone").value = prefs.ringtone || "persistlink";
  if ($("#pref-notify")) $("#pref-notify").checked = prefs.notify !== false;
  if ($("#set-notifytone")) $("#set-notifytone").value = prefs.notifytone || "persistlink";
  applySimple();
  if (CONF.version) $("#version").textContent = "الإصدار " + CONF.version;
  renderAccount(); renderRecent(); renderQuick(); renderContacts();
  if (NATIVE && NATIVE.setTitle) NATIVE.setTitle("sawa");
  if (!acct) return;
  if (H.c) H.c.close();
  const c = (H.c = new PLHub.Client(url, acct));
  PLM.attach(c);
  c.on("state", (st) => { netState(st); if (st === "online") renderCalls(); });
  const sendPush = (n) => { // FCM token from the native side (empty until Firebase has registered)
    const t = NATIVE && NATIVE.getPushToken ? NATIVE.getPushToken() : "";
    if (t) c.send({ t: "push", token: t }); else if (n < 6) setTimeout(() => sendPush(n + 1), 5000);
  };
  c.on("ready", (m) => {
    sendPush(0);
    (m.missed || []).forEach((x) => PLHub.data.addLog({ dir: "missed", id: x.from, name: x.name }));
    if (m.name) PLHub.data.setName(m.name);
    renderAccount(); renderContacts();
  });
  c.on("incoming", onIncoming); c.on("calling", (m) => startHubSession(m, "host")); c.on("call-state", onCallState);
  c.on("user", (m) => {
    const p = H.pendingAdd; if (!p || p.id !== m.id) return; H.pendingAdd = null;
    if (m.name == null) { $("#ct-msg").textContent = "هذا الرقم غير موجود"; return; }
    PLHub.data.addContact(m.id, p.name || m.name); $("#ct-id").value = $("#ct-name").value = ""; $("#ct-msg").textContent = "تم الحفظ"; renderContacts(); toast("أُضيفت جهة الاتصال");
  });
  c.on("blocked", (m) => PLHub.data.setBlocked(m.id, m.on));
  c.connect();
  PLHub.ice(url).then((servers) => {
    RtcLink.iceServers = servers;
    const turn = servers.some((x) => (Array.isArray(x.urls) ? x.urls : [x.urls]).some((u) => /^turns?:/.test(u)));
    $("#turn-state").textContent = turn ? "STUN + TURN جاهز" : "STUN فقط — قد تفشل الشبكات الصارمة";
    $("#turn-badge").textContent = turn ? "محسّن" : "أساسي";
    $("#turn-badge").className = "badge" + (turn ? "" : " off");
  });
}
function renderCalls() { renderQuick(); renderLog(); }
function dial(id, video = false) {
  if (!PLHub.data.account()) { showSetup(); return; }
  if (!H.c || !H.c.ready) return toast("غير متصل بالخادم، انتظر لحظة", 3000, "err");
  if (S.sig) {
    if (S.hubCall && S.sig.peerUp) return toast("أنت في مكالمة الآن، أنهِها أولاً");
    S.hubCall ? hangup() : endSession(true);   // a remote-control session or a call nobody joined must not block a new call
  }
  S.pendingVideo = !!video;
  H.c.call(id);
}
function showSetup() {
  localStorage.removeItem("pl_skipped");
  $("#acct-setup").hidden = false; $("#acct-main").hidden = true;
  const hub = PLHub.data.hubUrl() || CONF.hub || "";
  $("#server-input").value = hub; $("#server-row").hidden = !!hub;
  setTimeout(() => $("#hub-name").focus(), 80);
}
function openHost(url, sid, secret) {
  endSession(true);
  S.role = "host";
  const sig = (S.sig = new Signal(url, "host", secret, sid));
  sig.on("state", (st, d) => setStatus({ connected: "متصل", resumed: "استؤنفت المكالمة", reconnecting: `انقطع الاتصال، إعادة المحاولة (${Math.round(d / 1000)}ث)`, closed: "مغلق" }[st] || st));
  sig.on("error", (r) => setStatus("خطأ: " + r));
  sig.on("peer", (up, fresh) => {
    if (!up) return setStatus("الطرف الآخر غير متصل");
    setStatus("متصل");
    sendToPeer({ k: "mode", call: true });
    if (!S.rtc || fresh || !S.rtc.connected) {
      if (S.rtc) S.rtc.close();
      S.rtc = new RtcLink({ role: "host", signal: sig, onMessage: (m, ch) => routePeer(m, ch), onTrack: onRemoteTrack, onState: (c) => { if (c && S.pendingVideo) { S.pendingVideo = false; if (!S.cam) setTimeout(toggleVideo, 250); } if (!c && S.sig && S.sig.peerUp && Date.now() - (S.netWarned || 0) > 9000) { S.netWarned = Date.now(); toast("الاتصال ضعيف، جارٍ إعادة المحاولة…", 4000); } renderStat(); } });
      reattachCall();
    }
    sendFtResume();
  });
  sig.on("data", routePeer);
  sig.connect();
}
function startHubSession(m, role) {
  const out = role === "host";
  const name = PLHub.data.nameOf(out ? m.to : m.from) || m.name || PLHub.fmt(out ? m.to : m.from);
  S.callT0 = Date.now();
  S.callCtx = { id: m.call, peer: out ? m.to : m.from, dir: out ? "out" : "in", accepted: !out };
  const ctx = S.callCtx;
  if (out) openHost(H.c.signalUrl, m.session, m.secret); else openController(H.c.signalUrl, m.session, m.secret);
  S.callCtx = ctx; S.hubCall = true;       // endSession() inside open*() clears these
  S.sessionStart = Date.now(); S.sessionTx = new Set();
  PLHub.data.addLog({ dir: ctx.dir, id: ctx.peer, name: m.name, call: m.call });
  setCallMode(true);
  $("#session-title").textContent = "مكالمة";
  $("#call-who").textContent = name;
  $("#call-state").textContent = out ? "جارٍ الاتصال…" : "مكالمة واردة";
  paintAvatar($("#call-avatar"), name, ctx.peer);
  show("session"); renderContacts();
}
function onIncoming(m) {
  if (S.hubCall || H.incoming) { H.c.reject(m.call); return; }   // busy in a call; a remote-control session does not count
  const known = PLHub.data.isContact(m.from);
  if (PLHub.data.blocked().includes(PLHub.norm(m.from)) || (!known && !PLHub.data.prefs().allowUnknown)) {
    PLHub.data.addLog({ dir: "missed", id: m.from, name: m.name }); H.c.reject(m.call); renderLog(); return;
  }
  H.incoming = m;
  const name = PLHub.data.nameOf(m.from) || m.name || PLHub.fmt(m.from);
  paintAvatar($("#inc-avatar"), name, m.from);
  $("#inc-who").textContent = name;
  $("#inc-num").textContent = PLHub.fmt(m.from) + (known ? "" : " · غير محفوظ");
  $("#incoming").hidden = false; startRing();
  if (!PLHub.data.prefs().ring) playNotify();
}
function closeIncoming() { H.incoming = null; $("#incoming").hidden = true; stopRing(); }
$("#inc-accept").onclick = () => { const m = H.incoming; if (!m) return; closeIncoming(); if (S.sig && !S.hubCall) endSession(true); H.c.accept(m.call); startHubSession(m, "controller"); };
$("#inc-reject").onclick = () => { const m = H.incoming; if (!m) return; closeIncoming(); H.c.reject(m.call); renderLog(); };
function onCallState(m) {
  if (m.state === "accepted") {
    if (S.callCtx && S.callCtx.id === m.call) { S.callCtx.accepted = true; if (!S.callCtx.startedAt) S.callCtx.startedAt = Date.now(); }
    return;
  }
  if (!m.call && callWords[m.state]) return toast(callWords[m.state]);
  if (H.incoming && H.incoming.call === m.call) { PLHub.data.addLog({ dir: "missed", id: H.incoming.from, name: H.incoming.name }); closeIncoming(); renderContacts(); }
  if (S.callCtx && S.callCtx.id === m.call) { if (m.state === "missed") playNotify(); toast(callWords[m.state] || "انتهت المكالمة"); endSession(false); }
}
// Panic: ends every call and session at once, rejects a ringing call, revokes temporary links; no summary.
async function panic() {
  S.sessionStart = 0;
  const c = S.callCtx;
  try { if (c && H.c) (c.accepted ? H.c.end(c.id) : H.c.cancel(c.id)); } catch (e) {}
  try { if (H.incoming && H.c) { H.c.reject(H.incoming.call); closeIncoming(); } } catch (e) {}
  try { if (S.sig) S.sig.send({ k: "bye" }, true); } catch (e) {}
  try { if (typeof revokeSupportLinks === "function") await revokeSupportLinks(); } catch (e) {}
  chatReset(true);   // the live chat is wiped and this session's conversation is not archived
  endSession(false);
  toast("تم إنهاء كل الاتصالات", 4000);
}
function hangup() {
  const c = S.callCtx;
  if (c && H.c) (c.accepted ? H.c.end(c.id) : H.c.cancel(c.id));
  endSession(false);
}
$("#hub-create").onclick = async () => {
  const url = (PLHub.data.hubUrl() || $("#server-input").value.trim() || CONF.hub || "").replace(/\/+$/, "");
  const name = $("#hub-name").value.trim().slice(0, 40) || "مستخدم";
  if (!url) { $("#server-row").hidden = false; return ($("#hub-msg").textContent = "أدخل عنوان الخادم أولاً"); }
  if (!PLHub.okUrl(url)) return ($("#hub-msg").textContent = "العنوان يجب أن يبدأ بـ https://");
  $("#hub-create").disabled = true; $("#hub-msg").textContent = "جارٍ إنشاء رقمك…";
  try {
    const a = await PLHub.register(url, name); PLHub.data.setHubUrl(url); PLHub.data.setAccount(a);
    localStorage.removeItem("pl_skipped"); $("#hub-msg").textContent = "";
    $("#acct-setup").hidden = true; $("#acct-main").hidden = false;
    hubInit(); showTab("messages"); toast("تم إنشاء حسابك");
  } catch (e) { $("#hub-msg").textContent = "تعذّر: " + safeMsg(e); }
  $("#hub-create").disabled = false;
};
$("#me-copy").onclick = () => { const a = PLHub.data.account(); if (a) copyText(PLHub.fmt(a.id), "تم نسخ رقمك"); };
$("#set-phone-save").onclick = () => {
  PLHub.data.setProfilePhone($("#set-phone").value);
  $("#set-phone").value = PLHub.data.profilePhone();
  $("#set-phone-msg").textContent = "تم حفظ رقم التواصل على هذا الهاتف فقط.";
};
$("#phone-start").onclick = async () => {
  const account = PLHub.data.account(), phone = $("#set-phone").value.trim();
  if (!account) return showSetup();
  if (NATIVE && NATIVE.phoneStart) { $("#phone-verify-msg").textContent = "جارٍ طلب رمز التحقق…"; NATIVE.phoneStart(phone); return; }
  $("#phone-verify-msg").textContent = "جارٍ إرسال الرمز…";
  try {
    const result = await PLHub.phoneStart(PLHub.data.hubUrl(), account, phone);
    $("#phone-verify-msg").textContent = "أُرسل الرمز إلى الرقم المنتهي بـ " + result.last4 + ".";
    $("#phone-code").focus();
  } catch (e) { $("#phone-verify-msg").textContent = safeMsg(e); }
};
$("#phone-verify").onclick = async () => {
  const account = PLHub.data.account(), phone = $("#set-phone").value.trim(), code = $("#phone-code").value.trim();
  if (!account) return showSetup();
  if (NATIVE && NATIVE.phoneVerify) { $("#phone-verify-msg").textContent = "جارٍ التحقق…"; NATIVE.phoneVerify(code); return; }
  $("#phone-verify-msg").textContent = "جارٍ التحقق…";
  try {
    const result = await PLHub.phoneVerify(PLHub.data.hubUrl(), account, phone, code);
    PLHub.data.setProfilePhone(phone); $("#set-phone").value = PLHub.data.profilePhone();
    $("#phone-code").value = "";
    $("#phone-verify-msg").textContent = "تم توثيق الرقم المنتهي بـ " + result.last4 + ".";
  } catch (e) { $("#phone-verify-msg").textContent = safeMsg(e); }
};
$("#ct-add").onclick = () => {
  const id = PLHub.norm($("#ct-id").value); if (id.length !== 9) return ($("#ct-msg").textContent = "الرقم 9 أرقام");
  if (!H.c || !H.c.ready) return ($("#ct-msg").textContent = "غير متصل بالخادم");
  H.pendingAdd = { id, name: $("#ct-name").value.trim() }; $("#ct-msg").textContent = ""; H.c.lookup(id);
};
async function doRestore(text, pin) {
  text = String(text || "").trim(); if (!text) return;
  try {
    if (PLSecure.isLocked(text)) {
      pin = String(pin || $("#hub-pin").value || $("#sw-pin").value || "").trim();
      if (pin.length < 6) pin = await askPin("رمز الاستعادة محمي", "أدخل PIN الذي اخترته مع الرمز.");
      if (!pin) return;
      await PLHub.restore(text, pin);
    } else await PLHub.restore(text);
    localStorage.removeItem("pl_skipped"); $("#hub-msg").textContent = ""; $("#acct-setup").hidden = true; $("#acct-main").hidden = false;
    hubInit(); showTab("messages"); toast("تم استرجاع رقمك");
  } catch (e) { $("#hub-msg").textContent = safeMsg(e); toast(safeMsg(e), 4000, "err"); }
}
$("#sw-go").onclick = () => doRestore($("#sw-code").value, $("#sw-pin").value);
$("#sw-scan").onclick = () => { S.scanFor = "restore"; startScan(); };
$("#hub-restore-go").onclick = () => doRestore($("#hub-restore").value, $("#hub-pin").value);
$("#hub-restore-scan").onclick = () => { S.scanFor = "restore"; startScan(); };
$("#hub-scan-server").onclick = () => { S.scanFor = "hub"; startScan(); };
$("#me-backup-copy").onclick = () => copyText($("#me-backup").value, "تم نسخ رمز الاستعادة");
$("#skip-account").onclick = () => { localStorage.setItem("pl_skipped", "1"); $("#acct-setup").hidden = true; $("#acct-main").hidden = false; renderAccount(); showTab("support"); toast("يمكنك إنشاء حساب من الإعدادات"); };
$("#set-name-save").onclick = () => {
  if (!PLHub.data.account()) return showSetup();
  const name = $("#set-name").value.trim().slice(0, 40); if (!name) return ($("#set-name-msg").textContent = "أدخل اسماً");
  PLHub.data.setName(name); if (H.c) H.c.rename(name); renderAccount(); $("#set-name-msg").textContent = "تم الحفظ"; toast("تم تحديث الاسم");
};
$("#btn-backup2").onclick = async () => {
  if (!PLHub.data.account()) return showSetup();
  const p1 = await askPin("اختر PIN لرمز الاستعادة", "6 أرقام على الأقل، ولا نستطيع استعادته إن نسيته.");
  if (!p1) return;
  const p2 = await askPin("تأكيد PIN", "أعد إدخال الرقم نفسه.");
  if (p2 !== p1) return toast("الرقمان غير متطابقين", 3000, "err");
  try { showCode("رمز الاستعادة المحمي", await PLHub.sealedBackup(p1)); }
  catch (e) { toast("تعذّر إنشاء الرمز: " + safeMsg(e), 4000, "err"); }
};
$("#btn-rotate2").onclick = async () => {
  if (!PLHub.data.account()) return showSetup();
  if (!(await ask("سيُولَّد مفتاح جديد وتتوقف النسخ القديمة. المتابعة؟"))) return;
  try { await PLHub.rotate(PLHub.data.hubUrl(), PLHub.data.account()); hubInit(); toast("تم توليد مفتاح جديد"); }
  catch (e) { toast("تعذّر: " + safeMsg(e), 4000, "err"); }
};
async function changeServer() {
  const url = await askText("عنوان الخادم", PLHub.data.hubUrl() || CONF.hub || "");
  if (!url) return;
  if (!PLHub.okUrl(url)) return toast("العنوان يجب أن يبدأ بـ https", 3500, "err");
  if (PLHub.data.account() && !(await ask("تغيير الخادم سيحذف الحساب الحالي من هذا الجهاز (تبقى جهات الاتصال). المتابعة؟"))) return;
  PLHub.data.setHubUrl(PLHub.cleanUrl(url)); PLHub.data.setAccount(null);
  if (H.c) { H.c.close(); H.c = null; }
  showSetup(); hubInit(); toast("حدّث الخادم، أنشئ حساباً أو استعده");
}
$("#btn-server").onclick = changeServer; $("#btn-server2").onclick = changeServer;
$("#pref-unknown").onchange = (e) => { PLHub.data.setPref("allowUnknown", e.target.checked); toast(e.target.checked ? "ستُقبل مكالمات غير المعروفين" : "ستُرفض مكالمات غير المعروفين"); };
$("#pref-ring").onchange = (e) => PLHub.data.setPref("ring", e.target.checked);
$("#pref-theme").onchange = (e) => { PLHub.data.setPref("theme", e.target.value); PLTheme.apply(e.target.value); };
$("#pref-simple").onchange = (e) => { PLHub.data.setPref("simple", e.target.checked); applySimple(); toast(e.target.checked ? "تم تشغيل الوضع البسيط" : "تم إيقاف الوضع البسيط"); };
$("#set-ringtone").onchange = (e) => { PLHub.data.setPref("ringtone", e.target.value); toast("تم تغيير نغمة الرنين"); };
$("#test-ringtone").onclick = previewRingtone;
$("#pref-notify").onchange = (e) => { PLHub.data.setPref("notify", e.target.checked); if (e.target.checked) playNotify(true); };
$("#set-notifytone").onchange = (e) => { PLHub.data.setPref("notifytone", e.target.value); playNotify(true); };
$("#test-notifytone").onclick = () => playNotify(true);
$("#copy-code").onclick = () => { const a = PLHub.data.account(); if (a) copyText(PLHub.contactCode(), "تم نسخ بطاقتك"); else showSetup(); };
$("#share-card").onclick = async () => { const a = PLHub.data.account(); if (!a) return showSetup(); const text = PLHub.contactCode(); try { if (navigator.share) await navigator.share({ title: "sawa", text }); else copyText(text, "تم نسخ بطاقتك"); } catch (e) {} };
$("#scan-contact").onclick = () => { S.scanFor = "contact"; startScan(); };
$("#clear-log").onclick = async () => { if (await ask("مسح سجل المكالمات من هذا الجهاز؟")) { PLHub.data.clearLog(); renderLog(); } };
$("#go-settings").onclick = () => showTab("settings");
$("#btn-panic").onclick = panic;
PLTest.mount($("#device-test"), { hubUrl: () => PLHub.data.hubUrl(), ask });
$("#open-people").onclick = () => showTab("people");
$("#new-call").onclick = () => { if (!PLHub.data.account()) showSetup(); else { showTab("people"); setTimeout(() => $("#contact-search").focus(), 120); } };
$("#msg-new").onclick = () => { if (!PLHub.data.account()) showSetup(); else { showTab("people"); setTimeout(() => $("#contact-search").focus(), 120); } };
$("#desktop-hint").onclick = () => toast("ثبّت نسخة Windows، اضغط «بدء مشاركة الشاشة»، ثم امسح الباركود هنا.", 6000);
$("#hub-restore").addEventListener("input", (e) => { $("#pin-row").hidden = !PLSecure.isLocked(e.target.value); });
document.querySelectorAll(".tabbar button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
$("#contact-search").addEventListener("input", renderContacts);
hubInit();
renderRecent();
handleDeepLink();

async function openSupportToken(tok) {
  if (/^PL1\./.test(tok)) { show("home"); showTab("support"); $("#code").value = tok; return connect(tok); }
  const hub = PLHub.data.hubUrl();
  if (!hub) { showSetup(); toast("اضبط الخادم أولاً ثم أعد فتح الرابط", 4500); return; }
  try { const code = (await PLHub.linkRedeem(hub, tok)).code; show("home"); showTab("support"); $("#code").value = code; connect(code); }
  catch (e) { toast("الرابط منتهي أو استُخدم من قبل", 5000); }
}
async function revokeSupportLinks() {
  const a = PLHub.data.account(), hub = PLHub.data.hubUrl();
  if (a && hub) { try { await PLHub.linkRevoke(hub, a); } catch (e) {} }
}
function handleDeepLink() {
  const raw = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (!raw) return;
  history.replaceState(null, "", location.pathname);
  if (/^PL1\./.test(raw)) return connect(raw);
  const call = raw.match(/^call\/(\d{9})$/);
  if (call) {
    const go = () => { if (H.c && H.c.ready) dial(call[1]); else { showSetup(); toast("أنشئ حسابك ثم أعد فتح الرابط للاتصال بـ " + PLHub.fmt(call[1]), 5000); } };
    if (PLHub.data.account()) { let n = 0; const t = setInterval(() => { if (H.c && H.c.ready) { clearInterval(t); dial(call[1]); } if (++n > 40) clearInterval(t); }, 250); } else go();
    return;
  }
  const sup = raw.match(/^support\/(.+)$/);
  if (sup) { openSupportToken(decodeURIComponent(sup[1])); return; }
}


// ---------------------------------------------------------------- remote mode (touchpad + media + shortcuts)
function setMode(mode) {
  const remote = mode === "remote";
  if (S.mode === mode) return;
  S.mode = mode;
  $("#stage").hidden = remote; $("#remote").hidden = !remote;
  document.body.classList.toggle("remote-mode", remote);
  $("#b-mode").classList.toggle("on", remote);
  if (S.sig && S.sig.open) sendToPeer({ k: "video", on: !remote }); // remote mode needs no picture: saves data and battery
  if (!remote && S.dragLock) setDragLock(false);
}
S.mode = "screen";
$("#b-mode").onclick = () => setMode(S.mode === "remote" ? "screen" : "remote");
function sendRel(dx, dy) { sendInput({ k: "mouse", type: "rel", dx, dy }); }
function btn(type, button) { sendInput({ k: "mouse", type, button }); }
function setDragLock(on) { S.dragLock = on; $("#r-lock").classList.toggle("on", on); btn(on ? "bdown" : "bup", 0); }

const pad = $("#pad"), PD = { mode: "none", lx: 0, ly: 0, t0: 0, moved: false, hold: null, dragging: false, ax: 0, ay: 0, last: 0, scrollY: 0, twoMoved: false };
const gain = (d) => { const base = parseFloat($("#r-speed").value) || 2; return base * (1 + Math.min(1.8, d / 14)); }; // faster swipe = longer reach
function flushRel() { if (PD.ax || PD.ay) { sendRel(PD.ax, PD.ay); PD.ax = PD.ay = 0; } PD.last = performance.now(); }
pad.addEventListener("touchstart", (e) => {
  e.preventDefault(); pad.classList.add("active");
  if (e.touches.length === 1) {
    const t = e.touches[0];
    Object.assign(PD, { mode: "one", lx: t.clientX, ly: t.clientY, t0: Date.now(), moved: false, dragging: false, ax: 0, ay: 0 });
    clearTimeout(PD.hold);
    PD.hold = setTimeout(() => { if (PD.mode === "one" && !PD.moved) { PD.dragging = true; btn("bdown", 0); pad.classList.add("dragging"); if (NATIVE) NATIVE.vibrate(25); } }, 420);
  } else if (e.touches.length === 2) {
    clearTimeout(PD.hold);
    if (PD.dragging) { btn("bup", 0); PD.dragging = false; pad.classList.remove("dragging"); }
    const a = e.touches[0], b = e.touches[1];
    Object.assign(PD, { mode: "two", scrollY: (a.clientY + b.clientY) / 2, twoMoved: false, t0: Date.now() });
  }
}, { passive: false });
pad.addEventListener("touchmove", (e) => {
  e.preventDefault();
  if (PD.mode === "one" && e.touches.length === 1) {
    const t = e.touches[0], dx = t.clientX - PD.lx, dy = t.clientY - PD.ly;
    if (!PD.moved && Math.hypot(dx, dy) > 4) { PD.moved = true; if (!PD.dragging) clearTimeout(PD.hold); }
    if (PD.moved) { const g = gain(Math.hypot(dx, dy)); PD.ax += dx * g; PD.ay += dy * g; if (performance.now() - PD.last > 14) flushRel(); }
    PD.lx = t.clientX; PD.ly = t.clientY;
  } else if (PD.mode === "two" && e.touches.length === 2) {
    const y = (e.touches[0].clientY + e.touches[1].clientY) / 2, d = y - PD.scrollY;
    if (Math.abs(d) > 6) { sendInput({ k: "mouse", type: "wheel", dy: -d / 22 }); PD.scrollY = y; PD.twoMoved = true; }
  }
}, { passive: false });
function padEnd(e) {
  e.preventDefault(); clearTimeout(PD.hold); flushRel();
  if (PD.mode === "one") {
    if (PD.dragging) { btn("bup", 0); PD.dragging = false; pad.classList.remove("dragging"); }
    else if (!PD.moved && Date.now() - PD.t0 < 300) btn("click", 0);
  } else if (PD.mode === "two" && !PD.twoMoved && Date.now() - PD.t0 < 300) btn("click", 2); // two-finger tap = right click
  if (e.touches.length === 0) { PD.mode = "none"; pad.classList.remove("active"); }
}
pad.addEventListener("touchend", padEnd, { passive: false });
pad.addEventListener("touchcancel", padEnd, { passive: false });

$("#r-left").onclick = () => btn("click", 0);
$("#r-right").onclick = () => btn("click", 2);
$("#r-lock").onclick = () => setDragLock(!S.dragLock);
for (const b of document.querySelectorAll("#remote [data-media]")) b.onclick = () => { sendInput({ k: "media", key: b.dataset.media }); if (NATIVE) NATIVE.vibrate(15); };
for (const b of document.querySelectorAll("#remote [data-k]")) b.onclick = () => keyTap(b.dataset.k, modFlags());
for (const b of document.querySelectorAll("#remote [data-combo]")) b.onclick = () => runCombo(b.dataset.combo);
for (const b of document.querySelectorAll("#remote [data-sys]")) b.onclick = () => {
  const label = b.dataset.sys === "lock" ? "قفل شاشة الحاسوب؟" : "إدخال الحاسوب في وضع السكون؟ (سيقطع الاتصال)";
  ask(label).then((yes) => { if (yes) sendInput({ k: "sys", cmd: b.dataset.sys }); });
};
