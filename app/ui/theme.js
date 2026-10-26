// Appearance: "dark" (default), "light" or "auto" (follows the system). Loaded in <head> so the right colors show before the first paint.
// Pure resolve() is unit-tested in Node: node app/tests/test_theme.js
const PLTheme = (() => {
  const COLORS = { dark: "#0a0b10", light: "#eceef2" };
  const resolve = (pref, systemLight) => (pref === "light" ? "light" : pref === "auto" ? (systemLight ? "light" : "dark") : "dark");
  function stored() { try { return (JSON.parse(localStorage.getItem("pl_prefs")) || {}).theme || "dark"; } catch (e) { return "dark"; } }
  function apply(pref) {
    const mq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : null;
    const t = resolve(pref || stored(), !!(mq && mq.matches));
    document.documentElement.dataset.theme = t;
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute("content", COLORS[t]);
    return t;
  }
  if (typeof document !== "undefined") {
    apply();
    try { matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (stored() === "auto") apply(); }); } catch (e) { /* old engines */ }
  }
  return { resolve, apply, stored, COLORS };
})();
if (typeof module !== "undefined") module.exports = PLTheme;
