// Unit test for the theme choice. Run: node app/tests/test_theme.js
const assert = require("assert");
const T = require("../ui/theme.js");
let n = 0; const ok = (c, m) => { assert.ok(c, m); console.log("PASS " + m); n++; };
ok(T.resolve("dark", true) === "dark" && T.resolve("dark", false) === "dark", "dark stays dark whatever the system says");
ok(T.resolve("light", false) === "light", "light stays light");
ok(T.resolve("auto", true) === "light" && T.resolve("auto", false) === "dark", "auto follows the system");
ok(T.resolve(undefined, true) === "dark" && T.resolve("nonsense", true) === "dark", "unknown or missing values fall back to dark");
console.log(`\n${n} theme checks passed`);
