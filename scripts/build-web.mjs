// Copy the static web app into www/ for Capacitor (the repo root also holds tools, android/, etc.)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "www");
const files = ["index.html", "manifest.webmanifest", "sw.js", "css", "js", "icons"];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const f of files) fs.cpSync(path.join(root, f), path.join(out, f), { recursive: true });
console.log(`Copied ${files.join(", ")} → www/`);
