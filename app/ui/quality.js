// Adaptive screen quality: three levels, switched from getStats samples (loss, round trip, encoder limit reason).
// Pure logic (no DOM, no WebRTC) so it can be unit-tested in Node: node app/tests/test_quality.js
const PLQuality = (() => {
  const LEVELS = [
    { id: "high", name: "عالية", kbps: 8000, scale: 1, fps: 30 },
    { id: "mid", name: "متوسطة", kbps: 3000, scale: 1.5, fps: 24 },
    { id: "low", name: "منخفضة", kbps: 1000, scale: 2.5, fps: 15 },
  ];
  const DOWN_AFTER = 2;   // samples (2 s each) of bad network before stepping down: reacts in ~4 s
  const UP_AFTER = 8;     // samples of clean network before stepping up: ~16 s, so the level does not flap
  const init = () => ({ level: 0, bad: 0, good: 0, changed: false });
  function step(st, s) {
    const rtt = s.rtt != null ? s.rtt : (s.rttRemote || 0), loss = s.lossFrac || 0, limit = s.limit || "none";
    const bad = loss > 0.08 || rtt > 0.4 || limit === "bandwidth" || limit === "cpu";
    const good = loss < 0.02 && rtt < 0.15 && limit === "none";
    const n = { level: st.level, bad: st.bad, good: st.good, changed: false };
    if (bad) { n.bad++; n.good = 0; if (n.bad >= DOWN_AFTER && n.level < LEVELS.length - 1) { n.level++; n.bad = 0; n.changed = true; } }
    else if (good) { n.good++; n.bad = 0; if (n.good >= UP_AFTER && n.level > 0) { n.level--; n.good = 0; n.changed = true; } }
    else { n.bad = 0; n.good = 0; }
    return n;
  }
  return { LEVELS, init, step };
})();
if (typeof module !== "undefined") module.exports = PLQuality;
