// Client-side unit tests for the shared security and Hub modules (Node 20+; no browser needed).
// Run: node tools/test_client.js
const assert = require("assert");
const path = require("path");

const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
global.window = { PL_CONFIG: { hub: "https://hub.example.com" } };
global.PLSecure = require(path.join(__dirname, "..", "app", "ui", "secure.js"));
const PLHub = require(path.join(__dirname, "..", "app", "ui", "hub.js"));

let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); console.log("PASS " + name); pass++; };
(async () => {
  // --- formats
  ok(PLHub.fmt("123456789") === "123-456-789" && PLHub.norm("123-456-789") === "123456789", "number format and normalisation");

  // --- PIN backup crypto
  const payload = { h: "https://hub.example.com", i: "123456789", t: "secret-token", n: "أحمد" };
  const code = await PLSecure.seal(payload, "246810");
  ok(code.startsWith("PLA2.") && PLSecure.isLocked(code), "sealed backup uses the PLA2 envelope");
  const back = await PLSecure.open(code, "246810");
  ok(back.i === payload.i && back.t === payload.t && back.n === payload.n, "sealed backup round-trips");
  await assert.rejects(() => PLSecure.open(code, "000000"), /bad-pin/);
  ok(true, "wrong PIN is rejected");
  const tampered = code.slice(0, -4) + (code.slice(-4) === "AAAA" ? "BBBB" : "AAAA");
  await assert.rejects(() => PLSecure.open(tampered, "246810"));
  ok(true, "tampered ciphertext is rejected");

  // --- restore and local account
  PLHub.restore(code, "246810");
  const rd = await PLHub.restore(code, "246810");
  ok(rd.i === "123456789" && PLHub.data.account().token === "secret-token", "PLA2 restore sets the account");
  ok(PLHub.data.hubUrl() === "https://hub.example.com", "restore sets the hub address");
  const legacy = "PLA1." + Buffer.from(JSON.stringify(payload)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  PLHub.restore(legacy);
  ok(PLHub.data.account().id === "123456789", "legacy PLA1 restore still works");
  ok(PLHub.data.nameOf("123456789") === null, "contacts start empty");

  // --- contact card
  const card = PLHub.contactCode();
  const parsed = PLHub.parseContact(card);
  ok(card.startsWith("PLC1.") && parsed.id === "123456789" && parsed.name === "أحمد", "contact QR round-trips");

  // --- contacts + prefs
  PLHub.data.addContact("987654321", "سارة");
  ok(PLHub.data.nameOf("987-654-321") === "سارة" && PLHub.data.isContact("987654321"), "contact saved and found by any format");
  PLHub.data.removeContact("987654321");
  ok(!PLHub.data.isContact("987654321"), "contact removed");
  PLHub.data.setPref("allowUnknown", false);
  ok(PLHub.data.prefs().allowUnknown === false, "privacy preference persists");

  const accountBeforeMove = JSON.stringify(PLHub.data.account());
  const otherStoredData = [...store].filter(([key]) => key !== "pl_hub");
  for (const oldHub of ["https://fridge-societies-existence-suitable.trycloudflare.com", "https://isolated-student-prizes-pointer.trycloudflare.com/"]) {
    PLHub.data.setHubUrl(oldHub);
    ok(PLHub.data.hubUrl() === "https://sawa-hub.tailb71bf8.ts.net", "known temporary hub migrates to the stable endpoint");
    ok(JSON.stringify(PLHub.data.account()) === accountBeforeMove, "hub migration preserves the account token and number");
    assert.deepStrictEqual([...store].filter(([key]) => key !== "pl_hub"), otherStoredData);
  }
  PLHub.data.setHubUrl("https://other.example.com");
  ok(PLHub.data.hubUrl() === "https://other.example.com", "unrelated hub addresses are not migrated");
  PLHub.data.setHubUrl("https://hub.example.com");

  // --- HTTP helpers (mock fetch): registration, TURN/STUN, rotation, report
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    const u = String(url);
    if (u.endsWith("/api/register")) return { ok: true, json: async () => ({ id: "111222333", token: "t0", name: "T" }) };
    if (u.endsWith("/api/ice")) return { ok: true, json: async () => ({ iceServers: [{ urls: ["stun:x"] }, { urls: ["turn:y"], username: "u", credential: "c" }], ttl: 600 }) };
    if (u.endsWith("/api/rotate")) return { ok: true, json: async () => ({ id: "111222333", token: "t1" }) };
    if (u.endsWith("/api/report")) return { ok: true, json: async () => ({ ok: true, blocked: "987654321" }) };
    return { ok: false, status: 404, json: async () => ({ error: "nope" }) };
  };
  const reg = await PLHub.register("https://hub.example.com", "T");
  ok(reg.id === "111222333", "register parses the account");
  const servers = await PLHub.ice("https://hub.example.com");
  ok(servers.length === 2 && servers[1].urls[0] === "turn:y", "ICE list includes TURN from the hub");
  const rot = await PLHub.rotate("https://hub.example.com", reg);
  ok(rot.token === "t1" && PLHub.data.account().token === "t1", "rotate stores the new token");
  const rep = await PLHub.report("https://hub.example.com", rot, "987654321", "spam");
  ok(rep.blocked === "987654321", "report returns the blocked number");
  ok(calls.some((c) => c.url.endsWith("/api/report") && c.body.reason === "spam"), "report sends a reason");
  await assert.rejects(() => PLHub.register("http://evil.example", "T"), /insecure-hub/);
  ok(true, "plain http hub is refused");

  console.log(`\n${pass} client checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
