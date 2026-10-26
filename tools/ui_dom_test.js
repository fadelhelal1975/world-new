// Boots the real desktop UI in jsdom against a live backend + hub, then drives onboarding, contacts,
// an incoming call and PIN backup. Run: node tools/ui_dom_test.js <ui-url> <hub-url>
function loadJsdom() {
  try { return require("jsdom"); } catch (e) { return require(process.cwd() + "/.run/uitest/node_modules/jsdom"); }
}
const { JSDOM, VirtualConsole } = loadJsdom();
const { webcrypto } = require("crypto");
const assert = require("assert");

const uiUrl = process.argv[2], hubUrl = process.argv[3];
if (!uiUrl || !hubUrl) { console.error("usage: node ui_dom_test.js UI_URL HUB_URL"); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 12000, name = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) {}
    await sleep(80);
  }
  throw new Error("timeout: " + name);
}
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); console.log("PASS " + name); pass++; };

(async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => { if (!/Could not parse CSS|not implemented/i.test(e.message)) { errors.push(e.message); console.error("JSDOM:", e.message); } });
  vc.on("error", (...a) => { errors.push(a.join(" ")); console.error("CONSOLE:", ...a); });

  // Fetch and execute the page's scripts ourselves (same order): jsdom's parallel resource loader is flaky.
  const page = await (await fetch(uiUrl)).text();
  const srcs = [...page.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  const dom = new JSDOM(page.replace(/<script src="[^"]+"><\/script>/g, ""), {
    url: uiUrl, runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(window) {
      window.fetch = (url, opts) => fetch(new URL(url, uiUrl), opts);
      window.AbortController = global.AbortController;
      Object.defineProperty(window, "crypto", { value: webcrypto });
      window.confirm = () => true;
      window.alert = () => {};
      window.TextEncoder = TextEncoder; window.TextDecoder = TextDecoder;   // jsdom has none; the encrypted messenger needs them
      window.HTMLMediaElement.prototype.play = () => Promise.resolve();
      Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async () => {}, readText: async () => "" } });
      window.AudioContext = class { constructor() { this.destination = {}; this.currentTime = 0; } createGain() { return { gain: { value: 0 }, connect() {} }; } createOscillator() { return { type: "", frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; } createAnalyser() { return { fftSize: 0, getFloatTimeDomainData() {} }; } createMediaStreamSource() { return { connect() {} }; } close() {} };
    },
  });
  const w = dom.window, doc = w.document;
  const $ = (s) => doc.querySelector(s);
  const click = (s) => { const e = $(s); if (!e) throw new Error("missing " + s); e.click(); };
  const text = (s) => ($(s) ? $(s).textContent.trim() : "");
  for (const src of srcs) {
    const code = await (await fetch(new URL(src, uiUrl))).text();
    const s = doc.createElement("script"); s.textContent = code; doc.body.append(s);
  }

  await waitFor(() => $("#toast") && $("#onboarding"), 15000, "ui scripts");
  await waitFor(() => $("#onboarding").hidden === false, 12000, "onboarding");
  ok($("#ob-step-1").hidden === false, "first run starts at the name step");

  // --- create an account on the local hub
  $("#ob-name").value = "أحمد";
  $("#ob-server").value = hubUrl;
  click("#ob-create");
  await waitFor(() => $("#ob-step-2").hidden === false, 12000, "account created");
  const myNumber = $("#ob-number").textContent.replace(/\D/g, "");
  ok(/^\d{9}$/.test(myNumber), "onboarding shows a 9-digit number");
  click("#ob-done");
  await waitFor(() => $("#shell").hidden === false, 4000, "shell");
  await waitFor(() => $("#net-pill").classList.contains("online"), 8000, "online");
  ok(true, "shell opens and the hub connection is online");

  // --- add a contact that exists on the hub
  const regRes = await fetch(hubUrl + "/api/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "سارة" }) });
  const reg = await regRes.json();
  if (!reg.id || !reg.token) throw new Error("test hub refused a second account (" + regRes.status + "); use a fresh hub DB for each run");
  click("#btn-add-contact");
  await waitFor(() => $("#ac-num"), 3000, "add dialog");
  $("#ac-num").value = reg.id; $("#ac-name").value = "سارة";
  const addBtn = [...doc.querySelectorAll("#modal-root button")].find((b) => b.textContent.trim() === "إضافة");
  addBtn.click();
  await waitFor(() => [...doc.querySelectorAll("#contacts .title")].some((e) => e.textContent === "سارة"), 12000, "contact added");
  ok($("#contact-count").textContent !== "٠", "contact list shows the saved person");
  ok([...doc.querySelectorAll("#quick-contacts .quick-person")].length >= 1, "quick call strip fills");

  // --- contact QR / PIN backup
  click('#btn-myqr');
  await waitFor(() => $("#mq-box svg"), 5000, "contact QR");
  ok(true, "contact QR renders");
  click("#modal-root .modal-close");
  click("[data-view=settings]");
  click("#btn-backup");
  await waitFor(() => $("#bk-pin"), 3000, "backup dialog");
  $("#bk-pin").value = "246810"; $("#bk-pin2").value = "246810";
  [...doc.querySelectorAll("#modal-root button")].find((b) => b.textContent.trim() === "إنشاء الرمز").click();
  const code = await waitFor(() => { const el = $("#bk-code"); return el && el.textContent.startsWith("PLA2.") ? el.textContent : null; }, 10000, "sealed backup");
  ok(code.length > 40, "PIN-protected backup code is generated");
  click("#modal-root .modal-close");

  // --- ringing from the second account
  const acct = JSON.parse(w.localStorage.getItem("pl_acct"));
  const b = new WebSocket(hubUrl.replace(/^http/, "ws") + "/presence");
  await new Promise((res, rej) => { b.addEventListener("open", res); b.addEventListener("error", rej); });
  b.send(JSON.stringify({ t: "hello", id: reg.id, token: reg.token }));
  await new Promise((res) => b.addEventListener("message", (d) => { if (JSON.parse(d.data).t === "ready") res(); }));
  b.send(JSON.stringify({ t: "call", to: acct.id }));
  await waitFor(() => $("#incoming").hidden === false, 10000, "incoming call");
  ok(text("#inc-who") === "سارة", "incoming screen shows the contact name");
  click("#inc-accept");
  await waitFor(() => $("#view-session").classList.contains("active"), 6000, "call screen");
  ok($("#call-hud") !== null && doc.body.dataset.call === "1", "call mode shows the call HUD");

  // --- new in 2.3: peer-to-peer chat (the data channel is faked; there is no WebRTC in jsdom)
  const fake = w.eval("(S.rtc = { connected: true, stats: {}, sent: [], send(c, o) { this.sent.push([c, o]); return true; }, close() {} })");
  const bubbles = (root = "#chat-log") => [...doc.querySelectorAll(root + " .bubble")];
  ok($("#chat-panel").hidden === true, "chat panel starts closed");
  click("#c-chat");
  ok($("#chat-panel").hidden === false, "the chat button opens the panel during a call");
  $("#chat-input").value = "مرحبا <b>x</b>"; $("#chat-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  ok(fake.sent.length === 1 && fake.sent[0][0] === "ctl" && fake.sent[0][1].k === "chat" && fake.sent[0][1].text === "مرحبا <b>x</b>", "a message goes out over the ctl data channel, not the relay");
  ok(bubbles().length === 1 && bubbles()[0].classList.contains("me") && bubbles()[0].querySelector("b") === null, "own message shows as a bubble, markup escaped");
  ok($("#chat-input").value === "", "input is cleared after sending");
  w.chatSend("انتظر لحظة");
  ok(fake.sent[1][1].text === "انتظر لحظة" && bubbles().length === 2, "a second message goes out the same way and joins the thread");
  w.routePeer({ k: "chat", text: "<img src=x onerror=alert(1)>" }, "ctl");
  ok(bubbles().length === 3 && !bubbles()[2].classList.contains("me") && bubbles()[2].querySelector("img") === null && bubbles()[2].textContent.includes("<img src=x"), "incoming text is shown as plain text, never as HTML");
  w.routePeer({ k: "chat", text: "from the relay" });
  ok(bubbles().length === 3, "chat that arrives without a data channel (signaling relay) is ignored");
  w.routePeer({ k: "chat", text: "x".repeat(5000) }, "ctl");
  ok(bubbles().length === 4 && bubbles()[3].firstChild.textContent.length === 2000, "incoming messages are capped at 2000 characters");
  for (let i = 0; i < 20; i++) w.chatSend("flood " + i);
  ok(fake.sent.length <= 8, "outgoing messages are rate limited (" + fake.sent.length + " sent)");
  click("#chat-close");
  w.routePeer({ k: "chat", text: "أنت هنا؟" }, "ctl");
  ok($("#c-chat-badge").hidden === false && $("#c-chat-badge").textContent === "1", "a message while the panel is closed shows an unread badge");
  click("#c-chat");
  ok($("#c-chat-badge").hidden === true && bubbles().some((x) => x.textContent.includes("أنت هنا؟")), "opening the panel clears the badge and shows the message");
  const saved = JSON.parse(w.localStorage.getItem("pl_chats"));
  ok(saved.length === 1 && saved[0].peer === "سارة" && saved[0].msgs.length >= 5, "the conversation is archived locally under the contact");
  await sleep(2300);   // sessions shorter than 2 s get no summary
  w.eval("S.hello.test = {}");   // the test backend sets test flags, which hide the summary on purpose
  click("#disconnect");
  await waitFor(() => $("#shell").hidden === false && $("#view-session").classList.contains("active") === false, 6000, "session closed");
  ok(true, "call ends cleanly and returns to the app");
  await waitFor(() => $("#modal-root").hidden === false && $("#modal-root .bubble"), 4000, "chat-style session summary");
  ok(/انتهت المكالمة/.test(text("#modal-root h2")) && $("#modal-root .chat-sum") && $("#modal-root .bubble.me"), "the session summary is the chat archive view with the call stats");
  ok(!$("#modal-root").innerHTML.includes("<img"), "archive view contains no injected markup");
  const mbtn = (label) => [...doc.querySelectorAll("#modal-root .btn")].find((x) => x.textContent === label);
  mbtn("تم").click();
  click("#chat-archive-open");
  await waitFor(() => $("#modal-root .conv"), 3000, "archive list");
  ok(doc.querySelectorAll("#modal-root .conv").length === 1 && /سارة/.test(text("#modal-root .conv")), "the archive lists the conversation by contact");
  $("#modal-root .conv").click();
  await waitFor(() => $("#modal-root .bubble"), 3000, "archive thread");
  ok(doc.querySelectorAll("#modal-root .bubble").length >= 5, "opening a conversation shows its bubbles");
  mbtn("الأرشيف").click();
  await waitFor(() => $("#modal-root .conv"), 3000, "archive list again");
  mbtn("حذف الكل").click();
  await waitFor(() => /حذف كل/.test(text("#modal-root h2")) && mbtn("إلغاء"), 3000, "confirm");
  mbtn("حذف الكل").click();
  await waitFor(() => !w.localStorage.getItem("pl_chats"), 3000, "archive wiped");
  ok(true, "delete-all wipes the archive after confirmation");
  await sleep(200);
  w.eval("closeModal()");

  // --- new in 2.2: device test panel, quality pill, panic button
  ok(!!$("#device-test button") && /اختبر جهازي/.test($("#device-test button").textContent), "device test panel is mounted in settings");
  ok(!!$("#qual"), "adaptive quality pill exists");
  const gotMsgs = []; b.addEventListener("message", (d) => gotMsgs.push(JSON.parse(d.data)));
  b.send(JSON.stringify({ t: "call", to: acct.id }));
  await waitFor(() => $("#incoming").hidden === false, 10000, "second incoming call");
  click("#btn-panic");
  await waitFor(() => $("#incoming").hidden === true, 4000, "panic closes the ringing call");
  ok(true, "panic button rejects a ringing call and closes the screen");
  await waitFor(() => gotMsgs.some((m) => m.t === "call-state"), 6000, "caller told the call ended");
  ok(true, "the caller is told the call ended");

  // --- new in 2.3: offline messenger through the real hub (the raw socket plays the contact; both sides use the real e2e.js)
  const { Peer } = require("./e2e_peer.js");
  const peerB = await new Peer(b, reg).init();
  await waitFor(() => w.eval("!!PLHub.data.e2eKey()"), 8000, "app published its key");
  await peerB.send(acct.id, "مرحبا، هل أنت هنا؟");
  await waitFor(() => !$("#nav-msgs-badge").hidden, 8000, "unread badge");
  ok($("#nav-msgs-badge").textContent === "1", "an encrypted message from a contact shows an unread badge on the Messages tab");
  await waitFor(() => peerB.states.some((s) => s.state === "delivered"), 6000, "delivered receipt");
  ok(peerB.states.some((s) => s.state === "sent"), "the sender is told the hub stored it, then that it was delivered once the app decrypted it");
  click('[data-view="messages"]');
  await waitFor(() => $(".msg-row"), 4000, "conversation row");
  ok(/سارة/.test(text(".msg-row .title")) && /هل أنت هنا/.test(text(".msg-row .msg-prev")), "the Messages page lists the conversation with the contact name and a preview");
  click(".msg-row");
  ok(doc.querySelectorAll("#msg-log .bubble").length === 1 && !$("#msg-log .bubble").classList.contains("me") && $("#nav-msgs-badge").hidden === true, "opening it shows the decrypted bubble and clears the unread badge");
  ok(!$("#msg-call").hidden && !$("#msg-video").hidden && $("#msg-call").querySelector("svg") && $("#msg-video").querySelector("svg"), "the conversation header has voice-call and video-call icons");
  await waitFor(() => /رمز الأمان/.test(text("#msg-safety")), 5000, "safety number");
  ok(/\d{4} \d{4}/.test(text("#msg-safety")), "the conversation shows a safety number");
  $("#msg-input").value = "أنا هنا <b>x</b>"; $("#msg-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await waitFor(() => peerB.inbox.length === 1, 8000, "reply reaches the contact");
  ok(peerB.inbox[0].text === "أنا هنا <b>x</b>" && peerB.inbox[0].from === acct.id, "the contact decrypts the reply sent from the app");
  await waitFor(() => /✓✓/.test(text("#msg-log .bubble.me time")), 6000, "double tick");
  ok($("#msg-log .bubble.me b") === null, "the reply bubble shows delivered (✓✓) and no markup");
  $("#msg-input").value = "تم"; $("#msg-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await waitFor(() => peerB.inbox.length === 2 && peerB.inbox[1].text === "تم", 6000, "second message over the mailbox");
  ok(true, "a second message also travels through the encrypted mailbox");
  ok(doc.querySelector("#chat-quick") === null && doc.querySelector("#msg-quick") === null, "there is no suggested-replies row under the chat");
  b.send(JSON.stringify({ t: "call", to: acct.id }));
  await waitFor(() => $("#incoming").hidden === false, 10000, "third incoming call");
  click("#inc-accept");
  await waitFor(() => $("#view-session").classList.contains("active"), 6000, "third call screen");
  w.eval("(S.rtc = { connected: true, stats: {}, sent: [], send() { return true; }, close() {} })");
  click("#c-chat");
  w.chatSend("سري جداً"); w.routePeer({ k: "chat", text: "رد سري" }, "ctl");
  ok(/رد سري/.test(text("#chat-log .bubble:last-of-type")) && /سري جداً/.test(w.localStorage.getItem("pl_chats")), "second call: the live chat continues the history with this contact, and is archived");
  click("#btn-panic");
  await waitFor(() => $("#view-session").classList.contains("active") === false, 6000, "panic left the session");
  ok($("#chat-log").children.length === 0 && $("#chat-panel").hidden === true && $("#chat-input").value === "", "panic clears the live chat UI and closes the panel");
  ok(!(w.localStorage.getItem("pl_chats") || "").includes("سري"), "panic does not leave that session in the archive");
  ok((w.localStorage.getItem("pl_chats") || "").includes("هل أنت هنا"), "panic keeps older history with the same contact (it only forgets this session)");
  w.routePeer({ k: "chat", text: "late" }, "ctl");
  ok($("#chat-log").children.length === 0 && !(w.localStorage.getItem("pl_chats") || "").includes("late"), "a message arriving after panic is dropped");
  // offline delivery: the contact is away, the app sends, the hub keeps ciphertext, the contact comes back
  b.close(); await sleep(400);
  click('[data-view="messages"]'); click(".msg-row");
  $("#msg-input").value = "رسالة أثناء غيابك"; $("#msg-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await waitFor(() => /✓/.test(text("#msg-log .bubble.me:last-of-type time")), 8000, "stored tick");
  ok(!/✓✓/.test(text("#msg-log .bubble.me:last-of-type time")), "while the contact is away the message shows a single tick (stored at the hub)");
  const b6 = new WebSocket(hubUrl.replace(/^http/, "ws") + "/presence");
  await new Promise((res, rej) => { b6.addEventListener("open", res); b6.addEventListener("error", rej); });
  const peerB6 = new Peer(b6, reg); peerB6.k = peerB.k; peerB6.keys = peerB.keys;
  b6.send(JSON.stringify({ t: "hello", id: reg.id, token: reg.token }));
  await waitFor(() => peerB6.inbox.length === 1, 8000, "queued mail on reconnect");
  ok(peerB6.inbox[0].text === "رسالة أثناء غيابك", "the contact receives the waiting message when they come back");
  await waitFor(() => /✓✓/.test(text("#msg-log .bubble.me:last-of-type time")), 6000, "double tick after reconnect");
  ok(true, "the sender's tick turns double once it is collected");
  b6.close();

  $("#pref-theme").value = "light"; $("#pref-theme").dispatchEvent(new w.Event("change"));
  ok(doc.documentElement.dataset.theme === "light" && JSON.parse(w.localStorage.getItem("pl_prefs")).theme === "light", "the theme switch makes the whole app light and remembers the choice");
  $("#pref-theme").value = "dark"; $("#pref-theme").dispatchEvent(new w.Event("change"));
  ok(doc.documentElement.dataset.theme === "dark", "and switches back to dark");
  ok(errors.length === 0, "no runtime errors: " + errors.slice(0, 3).join(" | "));
  console.log(`\n${pass} DOM checks passed`);
  w.close();
  process.exit(0);
})().catch((e) => { console.error("FAIL", e.stack || e); process.exit(1); });
