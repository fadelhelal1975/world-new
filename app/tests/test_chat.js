// Unit tests for the pure chat logic. Run: node app/tests/test_chat.js
const assert = require("assert");
const C = require("../ui/chat.js");
let n = 0; const ok = (c, name) => { assert.ok(c, name); console.log("PASS " + name); n++; };
const mem = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; }, raw: m }; };

ok(C.clean("  hi\u0000 there‮ ") === "hi there", "clean strips control and bidi-override characters and trims");
ok(C.clean("x".repeat(5000)).length === C.MAX_LEN, "clean caps the length at 2000");
ok(C.clean(42) === "" && C.clean(null) === "" && C.clean({}) === "", "clean refuses non-strings");
ok(C.clean("سطر\nثاني") === "سطر\nثاني", "newlines and Arabic are kept");
ok(C.parseIncoming({ k: "chat", text: " مرحبا " }, "ctl") === "مرحبا", "a data-channel chat message is accepted");
ok(C.parseIncoming({ k: "chat", text: "hi" }, undefined) === null, "chat that came through the relay (no channel) is refused");
ok(C.parseIncoming({ k: "chat", text: "   " }, "ctl") === null && C.parseIncoming({ k: "chat" }, "ctl") === null && C.parseIncoming({ k: "x", text: "a" }, "ctl") === null, "empty or malformed packets are refused");
ok(C.parseIncoming({ k: "chat", text: "<img src=x onerror=1>" }, "ctl") === "<img src=x onerror=1>", "markup is kept as plain text (the UI renders it with textContent)");

let t = 0; const lim = C.limiter(3, 1000, () => t);
ok(lim.allow() && lim.allow() && lim.allow() && !lim.allow(), "limiter blocks the 4th event in the window");
t = 1001; ok(lim.allow(), "limiter allows again after the window passes");

const st = mem(); const s = C.store(st);
const a = s.create({ peer: "سارة", peerId: "123456789", kind: "call" });
ok(s.list().length === 0, "a conversation without messages is not listed");
ok(s.add(a, false, "مرحبا") && s.add(a, true, "أهلاً"), "messages are added");
ok(s.add(a, true, "   ") === null, "blank messages are not stored");
const b = s.create({ peer: "جهاز", kind: "support" }); s.add(b, true, "تم");
ok(s.list().length === 2 && s.list()[0].id === b, "list is newest first");
ok(JSON.parse(st.raw[C.KEY]).length >= 2, "the archive is persisted");
const s2 = C.store(st);
ok(s2.get(a).msgs.length === 2 && s2.get(a).peer === "سارة" && s2.get(a).msgs[0].me === false, "a fresh store reloads the archive");
s2.remove(a); ok(s2.list().length === 1 && C.store(st).get(a) === null, "remove deletes one conversation for good");
for (let i = 0; i < C.MAX_MSGS + 20; i++) s2.add(b, true, "m" + i);
ok(s2.get(b).msgs.length === C.MAX_MSGS && s2.get(b).msgs.at(-1).text === "m" + (C.MAX_MSGS + 19), "a conversation keeps only the newest 500 messages");
for (let i = 0; i < C.MAX_CONVS + 10; i++) { const c = s2.create({ peer: "p" + i }); s2.add(c, true, "x"); }
ok(s2.list().length <= C.MAX_CONVS, "the archive keeps at most 60 conversations");
s2.clear(); ok(s2.list().length === 0 && st.getItem(C.KEY) === null, "clear wipes everything");
const bad = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("x"); } };
const s3 = C.store(bad); const c3 = s3.create({}); ok(s3.add(c3, true, "hi") && s3.list().length === 1, "works in memory when storage is blocked");
ok(C.QUICK.length >= 6 && C.QUICK.every((q) => q === C.clean(q)), "quick replies are clean strings");
console.log(`\n${n} chat checks passed`);
