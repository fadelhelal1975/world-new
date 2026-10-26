// "Test my device": microphone (record 3 s, play it back), speaker (you confirm you heard it), camera, server.
// Every failure turns into a short lesson in Arabic with the steps for this device (Windows or Android).
// Shared by the desktop app and the phone app. Pure helpers (lesson) are testable in Node.
const PLTest = (() => {
  const isAndroid = () => typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "");
  const plat = () => (isAndroid() ? "android" : "windows");

  function lesson(kind, err, platform) {
    const droid = platform === "android";
    const what = kind === "camera" ? "الكاميرا" : "الميكروفون";
    const name = err && (err.name || err);
    if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
      return { msg: `صلاحية ${what} مرفوضة`, steps: droid
        ? ["افتح إعدادات الهاتف ← التطبيقات ← sawa ← الأذونات", `فعّل إذن ${what}`, "ارجع للتطبيق وأعد الاختبار"]
        : ["افتح إعدادات Windows ← الخصوصية والأمان ← " + what, `فعّل «السماح للتطبيقات بالوصول إلى ${what}» و«تطبيقات سطح المكتب»`, "أعد الاختبار"] };
    }
    if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
      return { msg: `لم يُعثر على ${what}`, steps: droid
        ? [`تأكد أن ${what} الهاتف غير معطّلة`, "أعد تشغيل التطبيق ثم الاختبار"]
        : [`تأكد من توصيل ${what} (أو سماعة بميكروفون)`, "افتح إعدادات Windows ← النظام ← الصوت وتأكد أن الجهاز مفعّل", "أعد الاختبار"] };
    }
    if (name === "NotReadableError" || name === "AbortError" || name === "TrackStartError") {
      return { msg: `${what} مشغولة بتطبيق آخر`, steps: ["أغلق أي تطبيق يستخدمها (Zoom، Teams، المتصفح، تطبيق مكالمات)", "أعد الاختبار"] };
    }
    if (name === "quiet") {
      return { msg: "لم نسمع صوتاً من الميكروفون", steps: droid
        ? ["تكلم بصوت أعلى وقرّب الهاتف", "تأكد أن الميكروفون غير مغطّى ولا يستخدمه تطبيق آخر", "أعد الاختبار"]
        : ["تكلم بصوت أعلى وقرّب الميكروفون", "في إعدادات Windows ← الصوت ← الإدخال ارفع مستوى الميكروفون وتأكد أنه غير مكتوم", "أعد الاختبار"] };
    }
    if (name === "nospeaker") {
      return { msg: "لم تسمع تسجيلك", steps: droid
        ? ["ارفع صوت الوسائط من أزرار الهاتف", "افصل سماعة البلوتوث إن لم تكن قريبة", "أعد الاختبار"]
        : ["ارفع مستوى الصوت وتأكد أن مخرج الصوت الصحيح مختار (أسفل يمين شريط المهام)", "أعد الاختبار"] };
    }
    if (name === "nohub") {
      return { msg: "تعذّر الوصول إلى الخادم", steps: ["تأكد من اتصال الإنترنت أو الواي فاي", "إن كنت على شبكة عامة جرّب شبكة أخرى", "أعد الاختبار"] };
    }
    return { msg: `تعذّر اختبار ${what}`, steps: ["أعد تشغيل التطبيق ثم الاختبار", String((err && err.message) || err || "")].filter(Boolean) };
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function testMic(say) {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { return { ok: false, ...lesson("mic", e, plat()) }; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
      const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize); let peak = 0;
      const chunks = []; let rec = null;
      try { rec = new MediaRecorder(stream); rec.ondataavailable = (e) => e.data.size && chunks.push(e.data); rec.start(); } catch (e) { rec = null; }
      say("تكلّم الآن لمدة 3 ثوانٍ…");
      const t0 = Date.now();
      while (Date.now() - t0 < 3000) {
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (const v of buf) sum += v * v;
        peak = Math.max(peak, Math.sqrt(sum / buf.length));
        await wait(60);
      }
      let blob = null;
      if (rec) { await new Promise((res) => { rec.onstop = res; rec.stop(); }); blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" }); }
      ctx.close().catch(() => {});
      const level = Math.min(100, Math.round(peak * 400));
      if (peak < 0.01) return { ok: false, level, ...lesson("mic", "quiet", plat()) };
      return { ok: true, level, msg: `الميكروفون يعمل (مستوى الصوت ${level}%)`, blob };
    } finally { stream.getTracks().forEach((t) => t.stop()); }
  }

  async function testSpeaker(blob, say, confirm) {
    if (!blob) return { ok: null, msg: "تخطّينا اختبار السماعة (التسجيل غير متاح)" };
    say("استمع إلى تسجيلك…");
    const url = URL.createObjectURL(blob), a = new Audio(url);
    try { await a.play(); await new Promise((r) => { a.onended = r; setTimeout(r, 5000); }); }
    catch (e) { URL.revokeObjectURL(url); return { ok: false, msg: "تعذّر تشغيل الصوت", steps: ["تأكد من مستوى الصوت ثم أعد الاختبار"] }; }
    URL.revokeObjectURL(url);
    const heard = await confirm("هل سمعت تسجيلك بوضوح؟");
    return heard ? { ok: true, msg: "السماعة تعمل" } : { ok: false, ...lesson("speaker", "nospeaker", plat()) };
  }

  async function testCamera(video) {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: true }); }
    catch (e) { return { ok: false, ...lesson("camera", e, plat()) }; }
    try {
      video.srcObject = stream; video.hidden = false; await video.play().catch(() => {});
      for (let i = 0; i < 50 && !video.videoWidth; i++) await wait(60);
      if (!video.videoWidth) return { ok: false, msg: "الكاميرا لا ترسل صورة", steps: ["أغلق التطبيقات الأخرى التي تستخدم الكاميرا", "أعد الاختبار"] };
      const w = video.videoWidth, h = video.videoHeight;
      await wait(1200);
      return { ok: true, msg: `الكاميرا تعمل (${w}×${h})` };
    } finally { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; video.hidden = true; }
  }

  async function testHub(hubUrl) {
    if (!hubUrl) return { ok: null, msg: "لم يُضبط خادم بعد" };
    const t0 = performance.now();
    try {
      const base = hubUrl.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/+$/, "");
      const r = await fetch(base + "/health", { cache: "no-store" });
      if (!r.ok) throw new Error("http-" + r.status);
      const ms = Math.round(performance.now() - t0);
      return { ok: true, msg: `الخادم يستجيب خلال ${ms} ملّي ثانية`, ms };
    } catch (e) { return { ok: false, ...lesson("hub", "nohub", "") }; }
  }

  // Builds the whole panel inside `root`. opts.hubUrl() gives the current server, opts.ask(text) a yes/no dialog.
  function mount(root, opts = {}) {
    const el = (t, c, txt) => { const n = document.createElement(t); if (c) n.className = c; if (txt != null) n.textContent = txt; return n; };
    root.textContent = "";
    const intro = el("p", "muted small", "نسجّل 3 ثوانٍ من صوتك ونعيد تشغيلها، ونجرّب الكاميرا والخادم، ونخبرك أين المشكلة.");
    const go = el("button", "btn ghost", "اختبر جهازي");
    const live = el("p", "muted small test-live");
    const video = el("video", "test-cam"); video.muted = true; video.playsInline = true; video.hidden = true;
    const rows = el("div", "test-rows");
    root.append(intro, go, live, video, rows);
    const yesNo = opts.ask || ((q) => Promise.resolve(window.confirm(q)));
    function row(label, r) {
      const d = el("div", "test-row " + (r.ok === true ? "ok" : r.ok === false ? "bad" : "skip"));
      d.append(el("b", null, r.ok === true ? "✓" : r.ok === false ? "✗" : "•"), el("strong", null, label), el("span", "muted small", r.msg));
      if (r.steps && r.steps.length) { const ol = el("ol", "test-steps"); r.steps.forEach((s) => ol.append(el("li", null, s))); d.append(ol); }
      rows.append(d);
    }
    go.onclick = async () => {
      go.disabled = true; rows.textContent = ""; const report = { at: Date.now() };
      try {
        const m = await testMic((t) => (live.textContent = t)); report.mic = { ok: m.ok, level: m.level }; row("الميكروفون", m);
        const s = await testSpeaker(m.ok ? m.blob : null, (t) => (live.textContent = t), yesNo); report.speaker = { ok: s.ok }; row("السماعة", s);
        live.textContent = "نجرّب الكاميرا…";
        const c = await testCamera(video); report.camera = { ok: c.ok }; row("الكاميرا", c);
        live.textContent = "نجرّب الخادم…";
        const h = await testHub(opts.hubUrl && opts.hubUrl()); report.hub = { ok: h.ok, ms: h.ms }; row("الخادم", h);
        live.textContent = [m, s, c, h].every((x) => x.ok !== false) ? "كل شيء يعمل." : "وجدنا مشكلة، اتبع الخطوات تحت كل بند.";
        try { localStorage.setItem("pl_devtest", JSON.stringify(report)); } catch (e) { /* storage may be blocked */ }
      } catch (e) { live.textContent = "تعذّر إكمال الاختبار: " + e.message; }
      go.disabled = false; go.textContent = "أعد الاختبار";
    };
  }
  return { lesson, mount, testMic, testCamera, testHub };
})();
if (typeof module !== "undefined") module.exports = PLTest;
