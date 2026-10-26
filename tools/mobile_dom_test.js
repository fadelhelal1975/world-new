// Boots the real phone UI in jsdom against a local hub: onboarding, QR card, contacts, ringing, call UI, PIN backup.
// Run: node tools/mobile_dom_test.js <mobile-url> <hub-url>
function loadJsdom() {
  try { return require("jsdom"); } catch (e) { return require(process.cwd() + "/.run/uitest/node_modules/jsdom"); }
}
const { JSDOM, VirtualConsole } = loadJsdom();
const { webcrypto } = require("crypto");
const assert = require("assert");
const uiUrl = process.argv[2], hubUrl = process.argv[3];
if (!uiUrl || !hubUrl) { console.error("usage: node mobile_dom_test.js MOBILE_URL HUB_URL"); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 12000, name = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) {} await sleep(80); }
  throw new Error("timeout: " + name);
}
let pass = 0;
const ok = (c, n) => { assert.ok(c, n); console.log("PASS " + n); pass++; };

(async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => { if (!/Could not parse CSS|not implemented/i.test(e.message)) { errors.push(e.message); console.error("JSDOM:", e.message); } });
  // Load the page and run its scripts in the real order, but fetch them ourselves: jsdom's resource loader
  // occasionally drops a parallel script request, which looks like an app bug when it is not.
  const page = await (await fetch(uiUrl)).text();
  const srcs = [...page.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  const dom = new JSDOM(page.replace(/<script src="[^"]+"><\/script>/g, ""), {
    url: uiUrl, runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(window) {
      window.fetch = (url, opts) => fetch(new URL(url, uiUrl), opts);
      window.AbortController = global.AbortController;
      Object.defineProperty(window, "crypto", { value: webcrypto });
      window.confirm = () => true;
      window.TextEncoder = TextEncoder; window.TextDecoder = TextDecoder;   // jsdom has none; the encrypted messenger needs them
      window.HTMLMediaElement.prototype.play = () => Promise.resolve();
      Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async () => {}, readText: async () => "" } });
      window.AudioContext = class { constructor() { this.destination = {}; } createGain() { return { gain: { value: 0 }, connect() {} }; } createOscillator() { return { type: "", frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; } close() {} };
    },
  });
  const w = dom.window, doc = w.document;
  const $ = (s) => doc.querySelector(s);
  const click = (s) => { const e = $(s); if (!e) throw new Error("missing " + s); e.click(); };
  for (const src of srcs) {
    const code = await (await fetch(new URL(src, uiUrl))).text();
    const s = doc.createElement("script"); s.textContent = code; doc.body.append(s);
  }
  await waitFor(() => $("#acct-setup") && $("#acct-setup").hidden === false, 30000, "mobile setup");
  ok(true, "first run shows the setup screen");

  $("#hub-name").value = "أحمد"; $("#server-input").value = hubUrl;
  click("#hub-create");
  await waitFor(() => $("#acct-main").hidden === false, 12000, "account");
  const my = $("#me-id").textContent.replace(/\D/g, "");
  ok(/^\d{9}$/.test(my), "mobile account created with a 9-digit number");
  await waitFor(() => $("#my-qr svg"), 5000, "QR card");
  ok(true, "contact QR card renders offline");

  const regRes = await fetch(hubUrl + "/api/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "سارة" }) });
  const reg = await regRes.json();
  if (!reg.id || !reg.token) throw new Error("test hub refused a second account (" + regRes.status + "); use a fresh hub DB for each run");
  click("[data-tab=people]");
  $("#ct-id").value = reg.id; $("#ct-name").value = "سارة"; click("#ct-add");
  await waitFor(() => [...doc.querySelectorAll("#contacts .nm")].some((e) => e.textContent.startsWith("سارة")), 10000, "contact");
  ok(true, "contact added from the people tab");
  ok([...doc.querySelectorAll("#quick-contacts .quick-person")].length >= 1, "quick call strip fills");
  click("#contacts .ghost");
  await waitFor(() => $("#chats").hidden === false, 3000, "open contact chat");
  ok(/سارة/.test($("#chats-title").textContent) && !$("#msg-form").hidden, "a contact opens directly into its encrypted conversation");
  click("#chats-back");

  // settings: PIN backup
  click("[data-tab=settings]");
  click("#btn-backup2");
  for (let i = 0; i < 2; i++) {
    await waitFor(() => $("#pinbox").hidden === false, 3000, "pin prompt");
    $("#pin-input").value = "246810"; click("#pin-yes");
    await sleep(150);
  }
  const code = await waitFor(() => { const e = $("#code-text"); return !$("#codebox").hidden && e.value.startsWith("PLA2.") ? e.value : null; }, 8000, "sealed backup");
  ok(code.length > 40, "mobile creates a PIN-protected backup");
  click("#code-close");

  $("#set-phone").value = "+964 770 123 4567"; click("#set-phone-save");
  ok(w.localStorage.getItem("pl_profile_phone").includes("770 123"), "an optional contact number stays only in the phone's local profile");

  // ringing and call screen
  const acct = JSON.parse(w.localStorage.getItem("pl_acct"));
  const b = new WebSocket(hubUrl.replace(/^http/, "ws") + "/presence");
  await new Promise((res, rej) => { b.addEventListener("open", res); b.addEventListener("error", rej); });
  b.send(JSON.stringify({ t: "hello", id: reg.id, token: reg.token }));
  await new Promise((res) => b.addEventListener("message", (d) => { if (JSON.parse(d.data).t === "ready") res(); }));
  b.send(JSON.stringify({ t: "call", to: acct.id }));
  await waitFor(() => $("#incoming").hidden === false, 10000, "incoming");
  ok($("#inc-who").textContent === "سارة", "incoming call shows the caller name");
  click("#inc-accept");
  await waitFor(() => $("#session").hidden === false && doc.body.dataset.call === "1", 6000, "call screen");
  ok($("#callui").hidden === false, "dedicated call UI opens");

  // --- new in 2.3: peer-to-peer chat (the data channel is faked; there is no WebRTC in jsdom)
  const fake = w.eval("(S.rtc = { connected: true, stats: {}, sent: [], send(c, o) { this.sent.push([c, o]); return true; }, close() {} })");
  const bubbles = (root = "#chat-log") => [...doc.querySelectorAll(root + " .bubble")];
  ok($("#chat").hidden === true, "chat sheet starts closed");
  click("#c-chat");
  ok($("#chat").hidden === false, "the call screen opens the chat sheet");
  $("#chat-input").value = "تم <i>x</i>"; $("#chat-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  ok(fake.sent.length === 1 && fake.sent[0][0] === "ctl" && fake.sent[0][1].k === "chat" && fake.sent[0][1].text === "تم <i>x</i>", "a message goes out over the ctl data channel, not the relay");
  ok(bubbles().length === 1 && bubbles()[0].classList.contains("me") && bubbles()[0].querySelector("i") === null, "own message shows as a bubble, markup escaped");
  w.chatSend("لا أرى الشاشة");
  ok(fake.sent[1][1].text === "لا أرى الشاشة" && bubbles().length === 2, "a second message goes out the same way and joins the thread");
  w.routePeer({ k: "chat", text: "<img src=x onerror=alert(1)>" }, "ctl");
  ok(bubbles().length === 3 && bubbles()[2].querySelector("img") === null, "incoming text is shown as plain text, never as HTML");
  w.routePeer({ k: "chat", text: "from the relay" });
  ok(bubbles().length === 3, "chat that arrives without a data channel (signaling relay) is ignored");
  w.routePeer({ k: "chat", text: "x".repeat(5000) }, "ctl");
  ok(bubbles()[3].firstChild.textContent.length === 2000, "incoming messages are capped at 2000 characters");
  for (let i = 0; i < 20; i++) w.chatSend("flood " + i);
  ok(fake.sent.length <= 8, "outgoing messages are rate limited (" + fake.sent.length + " sent)");
  click("#chat-close");
  w.routePeer({ k: "chat", text: "أنت هنا؟" }, "ctl");
  ok($("#c-chat-badge").hidden === false, "a message while the sheet is closed shows an unread badge");
  click("#c-chat");
  ok($("#c-chat-badge").hidden === true, "opening the sheet clears the badge");
  ok(JSON.parse(w.localStorage.getItem("pl_chats"))[0].msgs.length >= 5, "the conversation is archived locally");
  await sleep(2300);
  click("#c-end");
  await waitFor(() => $("#session").hidden === true, 6000, "call ended");
  ok(true, "call closes and returns to the tabs");
  await waitFor(() => $("#chats").hidden === false && $("#chats .bubble"), 4000, "chat-style summary");
  ok($("#chats .chat-sum") && $("#chats .bubble.me") && /انتهت المكالمة/.test($("#chats-title").textContent), "after the call the chat archive view shows the stats and the bubbles");
  click("#chats-back"); ok($("#chats").hidden === true, "back closes the conversation view");
  click('[data-tab="messages"]');
  await waitFor(() => $("#msg-list .conv"), 3000, "messages tab list");
  ok(doc.querySelectorAll("#msg-list .conv").length === 1 && /سارة/.test($("#msg-list .conv").textContent), "the Messages tab lists the conversation by contact");
  click("#msg-clear");
  await waitFor(() => $("#ask").hidden === false, 3000, "confirm");
  click("#ask-yes");
  await waitFor(() => !w.localStorage.getItem("pl_chats"), 3000, "wiped");
  ok(true, "delete-all wipes the archive after confirmation");

  // panic wipes the live chat and keeps the session out of the archive
  b.send(JSON.stringify({ t: "call", to: acct.id }));
  await waitFor(() => $("#incoming").hidden === false, 10000, "second incoming");
  click("#inc-accept");
  await waitFor(() => $("#session").hidden === false, 6000, "second call screen");
  w.eval("(S.rtc = { connected: true, stats: {}, sent: [], send() { return true; }, close() {} })");
  click("#c-chat"); w.chatSend("سري جداً"); w.routePeer({ k: "chat", text: "رد سري" }, "ctl");
  ok(/رد سري/.test(doc.querySelector("#chat-log .bubble:last-of-type").textContent), "second call: chat is live");
  click("#btn-panic");
  await waitFor(() => $("#session").hidden === true, 6000, "panic left the session");
  ok($("#chat-log").children.length === 0 && $("#chat").hidden === true, "panic clears the live chat UI");
  ok(!(w.localStorage.getItem("pl_chats") || "").includes("سري"), "panic does not leave that session in the archive");
  w.routePeer({ k: "chat", text: "late" }, "ctl");
  ok($("#chat-log").children.length === 0, "a message arriving after panic is dropped");

  // --- new in 2.3: offline messenger through the real hub (the raw socket plays the contact; both sides use the real e2e.js)
  const { Peer } = require("./e2e_peer.js");
  const peerB = await new Peer(b, reg).init();
  await waitFor(() => w.eval("!!PLHub.data.e2eKey()"), 8000, "app published its key");
  await peerB.send(acct.id, "مرحبا من الحاسوب");
  await waitFor(() => !$("#nav-msgs-badge").hidden, 8000, "unread badge");
  ok($("#nav-msgs-badge").textContent === "1", "an encrypted message from a contact shows an unread badge on the Messages tab");
  await waitFor(() => peerB.states.some((s) => s.state === "delivered"), 6000, "delivered receipt");
  ok(peerB.states.some((s) => s.state === "sent"), "the sender is told the hub stored it, then that it was delivered");
  click('[data-tab="messages"]');
  await waitFor(() => $("#msg-list .conv"), 4000, "conversation row");
  ok(/سارة/.test($("#msg-list .conv").textContent) && /مرحبا من الحاسوب/.test($("#msg-list .conv").textContent), "the Messages tab lists the conversation with a preview");
  click("#msg-list .conv");
  await waitFor(() => $("#chats").hidden === false && $("#chats .bubble"), 4000, "thread");
  ok(doc.querySelectorAll("#chats .bubble").length === 1 && !$("#chats .bubble").classList.contains("me") && $("#nav-msgs-badge").hidden === true, "opening it shows the decrypted bubble and clears the badge");
  ok(!$("#chats-call").hidden && !$("#chats-video").hidden, "the conversation header has voice-call and video-call icons");
  await waitFor(() => /رمز الأمان/.test($("#msg-safety").textContent), 5000, "safety number");
  ok(/\d{4} \d{4}/.test($("#msg-safety").textContent), "the conversation shows a safety number");
  $("#msg-input").value = "وصلت <b>x</b>"; $("#msg-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await waitFor(() => peerB.inbox.length === 1, 8000, "reply reaches the contact");
  ok(peerB.inbox[0].text === "وصلت <b>x</b>" && peerB.inbox[0].from === acct.id, "the contact decrypts the reply sent from the phone");
  await waitFor(() => /✓✓/.test(doc.querySelector("#chats .bubble.me time").textContent), 6000, "double tick");
  ok(doc.querySelector("#chats .bubble.me b") === null, "the reply bubble shows delivered (✓✓) and no markup");
  $("#msg-input").value = "تم"; $("#msg-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  await waitFor(() => peerB.inbox.length === 2 && peerB.inbox[1].text === "تم", 6000, "second message over the mailbox");
  ok(true, "a second message also travels through the encrypted mailbox");
  ok(doc.querySelector("#chat-quick") === null && doc.querySelector("#msg-quick") === null, "there is no suggested-replies row under the chat");
  click("#chats-back");
  b.close();
  $("#pref-theme").value = "light"; $("#pref-theme").dispatchEvent(new w.Event("change"));
  ok(doc.documentElement.dataset.theme === "light" && JSON.parse(w.localStorage.getItem("pl_prefs")).theme === "light", "the theme switch makes the whole app light and remembers the choice");
  $("#pref-theme").value = "dark"; $("#pref-theme").dispatchEvent(new w.Event("change"));
  ok(doc.documentElement.dataset.theme === "dark", "and switches back to dark");
  ok(errors.length === 0, "no runtime errors: " + errors.slice(0, 2).join(" | "));
  console.log(`\n${pass} mobile DOM checks passed`);
  w.close(); process.exit(0);
})().catch((e) => { console.error("FAIL", e.stack || e); process.exit(1); });
