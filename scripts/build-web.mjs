// Copy the static web app into www/ for Capacitor (the repo root also holds tools, android/, etc.)
// and add Capacitor's core script, which the Android app needs to reach its native plugins.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "www");
const files = ["index.html", "manifest.webmanifest", "sw.js", "css", "js", "icons"];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const f of files) fs.cpSync(path.join(root, f), path.join(out, f), { recursive: true });

// The native bridge alone has no Capacitor.registerPlugin: it comes from @capacitor/core.
// Load core's browser build before the app (APK only; the web version stays untouched).
const core = path.join(root, "node_modules", "@capacitor", "core", "dist", "capacitor.js");
fs.mkdirSync(path.join(out, "js", "vendor"), { recursive: true });
fs.copyFileSync(core, path.join(out, "js", "vendor", "capacitor.js"));
const indexFile = path.join(out, "index.html");
const html = fs.readFileSync(indexFile, "utf8");
const tag = '<script src="js/vendor/capacitor.js"></script>\n  <script type="module" src="js/app.js';
if (!html.includes('<script type="module" src="js/app.js')) {
  throw new Error("build-web: app.js script tag not found in index.html");
}
fs.writeFileSync(indexFile, html.replace('<script type="module" src="js/app.js', tag));

console.log(`Copied ${files.join(", ")} + Capacitor core → www/`);
