// Static UI check: catches the most common cause of a dead button (markup and code drifting apart).
// Run: node tools/ui_check.js [app/ui/index.html app/ui/app.js]
const fs = require("fs");
const path = require("path");
const [htmlPath = "app/ui/index.html", jsPath = "app/ui/app.js"] = process.argv.slice(2);
const html = fs.readFileSync(htmlPath, "utf8");
const js = fs.readFileSync(jsPath, "utf8");
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
const refs = [...new Set([...js.matchAll(/\$\$?\(\s*"#([A-Za-z0-9_-]+)"/g)].map((m) => m[1]))];
const missing = refs.filter((x) => !ids.includes(x));
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
const views = [...new Set([...html.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]))];
const badViews = views.filter((v) => !ids.includes("view-" + v));
const problems = [];
if (dup.length) problems.push("duplicate ids: " + dup.join(", "));
if (missing.length) problems.push("selectors without an element: " + missing.join(", "));
if (badViews.length) problems.push("data-view without a page: " + badViews.join(", "));
for (const s of scripts) {
  const local = s.startsWith("/ui/") ? s.replace(/^\/ui\//, "app/ui/") : path.resolve(path.dirname(htmlPath), s);
  if (!fs.existsSync(local)) problems.push("missing script: " + s);
}
console.log("ids: " + ids.length + ", selectors: " + refs.length + ", views: " + views.length + ", scripts: " + scripts.length);
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log("UI check passed");
