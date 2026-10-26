// PIN-protected account backup (PLA2). The restore code is encrypted with AES-GCM and a key derived from the PIN
// (PBKDF2-SHA-256, 210k rounds): a screenshot or a lost QR alone is not enough to take over the account.
// PLA1 codes (legacy, unencrypted) are still accepted on restore.
const PLSecure = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64u = (value) => {
    const bytes = typeof value === "string" ? enc.encode(value) : new Uint8Array(value);
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
  const subtle = globalThis.crypto && globalThis.crypto.subtle;

  async function key(pin, salt) {
    const base = await subtle.importKey("raw", enc.encode(String(pin)), "PBKDF2", false, ["deriveKey"]);
    return subtle.deriveKey({ name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" }, base,
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  async function seal(obj, pin) {
    if (!subtle) throw new Error("no-crypto");
    if (String(pin).length < 6) throw new Error("pin-too-short");
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({ name: "AES-GCM", iv }, await key(pin, salt), enc.encode(JSON.stringify(obj)));
    return "PLA2." + b64u(JSON.stringify({ v: 2, s: b64u(salt), i: b64u(iv), c: b64u(ct) }));
  }

  function isLocked(code) { return /^\s*PLA2\./.test(String(code || "")); }

  async function open(code, pin) {
    if (!subtle) throw new Error("no-crypto");
    const m = String(code).trim().match(/PLA2\.[A-Za-z0-9_\-]+/);
    if (!m) throw new Error("bad-code");
    let j;
    try { j = JSON.parse(dec.decode(unb64u(m[0].slice(5)))); } catch (e) { throw new Error("bad-code"); }
    if (j.v !== 2 || !j.s || !j.i || !j.c) throw new Error("bad-code");
    try {
      const pt = await subtle.decrypt({ name: "AES-GCM", iv: unb64u(j.i) }, await key(pin, unb64u(j.s)), unb64u(j.c));
      return JSON.parse(dec.decode(pt));
    } catch (e) { throw new Error("bad-pin"); }
  }

  return { seal, open, isLocked, b64u, unb64u };
})();
if (typeof module !== "undefined") module.exports = PLSecure;
