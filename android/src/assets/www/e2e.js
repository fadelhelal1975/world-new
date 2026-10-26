// End-to-end encryption for offline messages: ECDH P-256 key agreement + HKDF + AES-GCM (Web Crypto, also available in Node).
// The hub stores the public half ("x.y", base64url) and the opaque ciphertext; the private half never leaves the device.
// Unit-tested in Node: node app/tests/test_e2e.js
const PLE2E = (() => {
  const subtle = () => globalThis.crypto.subtle;
  const te = new TextEncoder(), td = new TextDecoder();
  const PUB = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
  const b64u = (buf) => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const unb64u = (s) => { const t = atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)); const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
  const pubJwk = (p) => { const [x, y] = p.split("."); return { kty: "EC", crv: "P-256", x, y, ext: true }; };
  const isPub = (p) => typeof p === "string" && PUB.test(p);

  // -> { pub: "x.y", d: "<private scalar>" }
  async function generate() {
    const kp = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const j = await subtle().exportKey("jwk", kp.privateKey);
    return { pub: j.x + "." + j.y, d: j.d };
  }
  const cache = new Map();
  async function aesKey(mine, theirPub) {
    const ck = mine.pub + ">" + theirPub;
    if (cache.has(ck)) return cache.get(ck);
    if (!isPub(theirPub) || !isPub(mine.pub)) throw new Error("bad-key");
    const priv = await subtle().importKey("jwk", { ...pubJwk(mine.pub), d: mine.d }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const pub = await subtle().importKey("jwk", pubJwk(theirPub), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const bits = await subtle().deriveBits({ name: "ECDH", public: pub }, priv, 256);
    const hk = await subtle().importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    // The salt is the two public keys in a fixed order, so both sides derive the same key.
    const salt = te.encode([mine.pub, theirPub].sort().join("|"));
    const key = await subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: te.encode("sawa-msg-v1") }, hk, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    cache.set(ck, key);
    return key;
  }
  // obj -> base64url(iv || ciphertext). The sender and recipient ids are authenticated, so a message cannot be replayed as if from someone else.
  async function seal(mine, theirPub, from, to, obj) {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(from + ">" + to) }, await aesKey(mine, theirPub), te.encode(JSON.stringify(obj)));
    const out = new Uint8Array(12 + ct.byteLength); out.set(iv); out.set(new Uint8Array(ct), 12);
    return b64u(out);
  }
  // -> object, or null when it was not encrypted for this pair of people / was tampered with
  async function open(mine, theirPub, from, to, ct) {
    try {
      const u = unb64u(ct); if (u.length < 29) return null;
      const pt = await subtle().decrypt({ name: "AES-GCM", iv: u.slice(0, 12), additionalData: te.encode(from + ">" + to) }, await aesKey(mine, theirPub), u.slice(12));
      return JSON.parse(td.decode(pt));
    } catch (e) { return null; }
  }
  // Both people see the same digits for the same pair of keys: reading them out loud proves nobody swapped a key.
  async function fingerprint(a, b) {
    if (!isPub(a) || !isPub(b)) return null;
    const u = new Uint8Array(await subtle().digest("SHA-256", te.encode([a, b].sort().join("|"))));
    const out = []; for (let i = 0; i < 6; i++) out.push(String(((u[i * 2] << 8) | u[i * 2 + 1]) % 10000).padStart(4, "0"));
    return out.join(" ");
  }
  // Trust on first use: remember the key a contact had when we first saw it, and say when it changes.
  function pins(storage, name = "pl_peerkeys") {
    const load = () => { try { return JSON.parse(storage.getItem(name)) || {}; } catch (e) { return {}; } };
    return {
      check(id, key) { const p = load(); return !p[id] ? "new" : p[id] === key ? "same" : "changed"; },
      set(id, key) { const p = load(); p[id] = key; try { storage.setItem(name, JSON.stringify(p)); } catch (e) {} },
    };
  }
  return { generate, seal, open, fingerprint, pins, isPub };
})();
if (typeof module !== "undefined") module.exports = PLE2E;
