#!/usr/bin/env node
/**
 * KM marker → GPS for AWAS / AES camera lists.
 *
 *   node tools/km-to-gps/km-to-gps.mjs [--input cameras-km.csv] [--validate] [--anchors] [--refresh]
 *
 *   --validate  hide each anchor in turn and measure how far off the script would place it
 *   --anchors   list every anchor per road (and the ones dropped as inconsistent), then stop
 *   --refresh   ignore ./cache and download everything again
 * For each list entry (road, KM, direction) the script:
 *  1. Picks the road definition from roads.json.
 *  2. Collects anchors = points with a known KM and GPS:
 *     - OSM KM markers (highway=milestone) next to the road;
 *     - KM rows of the road's Wikipedia interchange list, located by matching the exit
 *       number to OSM motorway_junction refs, or the name to OSM toll plazas, R&Rs and
 *       lay-bys (only roads with a "wiki" page in roads.json);
 *     - anchors listed in roads.json.
 *     Anchors that contradict their neighbours (distance by road ≠ KM difference) are dropped.
 *  3. Takes the anchors either side of the KM, routes between them along the
 *     right carriageway (OSRM), and walks the matching distance along that route.
 *  4. Compares the result with the place named in the list (e.g. "Pagoh") as a
 *     sanity check, and grades confidence.
 *
 * Output (in ./out): cameras.json (importable in the app), report.csv, preview.html.
 * Network responses are cached in ./cache, so re-runs are fast and polite.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(HERE, "cache");
const OUT_DIR = path.join(HERE, "out");
const UA = "awas-alert-km-tool/0.1 (prototype)";
const PENINSULA_BBOX = "1.2,99.6,6.8,104.6"; // s,w,n,e
const OVERPASS = "https://overpass-api.de/api/interpreter";
const OSRM = "https://router.project-osrm.org";
const NOMINATIM = "https://nominatim.openstreetmap.org/search";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : def;
};
const FLAG_VALIDATE = args.includes("--validate");
const FLAG_REFRESH = args.includes("--refresh");
const FLAG_ANCHORS = args.includes("--anchors");
const INPUT = path.resolve(HERE, opt("--input", "cameras-km.csv"));

/* ---------------- geometry ---------------- */

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function polyLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}
/** Point at distance d (m) along a polyline; clamps to the ends. */
function pointAt(pts, d) {
  if (d <= 0) return { ...pts[0] };
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (acc + seg >= d) {
      const t = seg ? (d - acc) / seg : 0;
      return {
        lat: pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * t,
        lng: pts[i - 1].lng + (pts[i].lng - pts[i - 1].lng) * t,
      };
    }
    acc += seg;
  }
  return { ...pts[pts.length - 1] };
}

/* ---------------- cached HTTP ---------------- */

const lastCall = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cachedJson(url, { body = null, minGapMs = 0, retries = 6 } = {}) {
  const key = crypto.createHash("sha1").update(url + "|" + (body || "")).digest("hex");
  const host = new URL(url).host.replace(/[^a-z0-9.]/gi, "_");
  const file = path.join(CACHE_DIR, host, `${key}.json`);
  if (!FLAG_REFRESH && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));

  let wait = 5000;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const since = Date.now() - (lastCall[host] || 0);
    if (since < minGapMs) await sleep(minGapMs - since);
    lastCall[host] = Date.now();
    let res;
    try {
      res = await fetch(url, {
        method: body ? "POST" : "GET",
        headers: {
          "User-Agent": UA,
          ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        body,
      });
    } catch (err) {
      res = { ok: false, status: 0, text: async () => String(err) };
    }
    const text = await res.text();
    if (res.ok && text.trim().startsWith("{") || res.ok && text.trim().startsWith("[")) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return JSON.parse(text);
    }
    if (attempt === retries) {
      throw new Error(`${host} failed (${res.status}): ${text.slice(0, 120).replace(/\s+/g, " ")}`);
    }
    process.stderr.write(`  ${host} busy (${res.status}), retrying in ${wait / 1000}s…\n`);
    await sleep(wait);
    wait = Math.min(wait * 2, 60000);
  }
}

/* ---------------- data sources ---------------- */

function parseKm(v) {
  if (v == null) return null;
  const m = String(v).replace(",", ".").match(/^\s*(?:km\s*)?(\d+(?:\.\d+)?)\s*(?:km)?\s*$/i);
  return m ? Number(m[1]) : null;
}

/** OSM KM markers within 60 m of ways whose ref matches the road. */
async function osmAnchors(road) {
  // Plain " ?" instead of \s: keeps Overpass QL string escaping simple
  const refRe = `(^|;) ?${road.osmRef} ?($|;)`;
  const q =
    `[out:json][timeout:170];` +
    `way["highway"~"^(motorway|trunk|primary|secondary)(_link)?$"]["ref"~"${refRe}"](${PENINSULA_BBOX})->.w;` +
    `node(around.w:60)["highway"="milestone"];out body;`;
  const data = await cachedJson(OVERPASS, { body: "data=" + encodeURIComponent(q), minGapMs: 2000 });
  const out = [];
  for (const n of data.elements || []) {
    const km = parseKm(n.tags?.distance);
    if (km == null) continue;
    // Marker on a different road (ref tag says so) → skip
    const ref = n.tags?.ref || n.tags?.["highway:ref"];
    if (ref && !new RegExp(refRe, "i").test(ref.split(":")[0])) continue;
    out.push({ km, lat: n.lat, lng: n.lon, source: `osm node ${n.id}` });
  }
  return out;
}

/* ---------------- Wikipedia junction lists ---------------- */

const WIKI_API = "https://en.wikipedia.org/w/api.php";

/** Split on `sep` outside {{templates}} and [[links]]. */
function splitTop(s, sep = "|") {
  const out = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === "{{" || two === "[[") { depth++; cur += two; i++; continue; }
    if ((two === "}}" || two === "]]") && depth > 0) { depth--; cur += two; i++; continue; }
    if (depth === 0 && s.startsWith(sep, i)) { out.push(cur); cur = ""; i += sep.length - 1; continue; }
    cur += s[i];
  }
  out.push(cur);
  return out;
}

function stripWiki(s) {
  let t = String(s ?? "").replace(/<br\s*\/?>/gi, " / ").replace(/<[^>]+>/g, "");
  let prev;
  do { prev = t; t = t.replace(/\{\{[^{}]*\}\}/g, ""); } while (t !== prev);
  return t
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/&nbsp;/g, " ")
    .replace(/'{2,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The "Interchange/Junction lists" section only (pages may list side roads further down). */
function junctionSection(text) {
  const head = text.match(/^==[^=].*\b(interchanges?|junctions?|exits?)\b.*\blists?\b.*==\s*$/im);
  if (!head) return "";
  const rest = text.slice(head.index + head[0].length);
  const end = rest.search(/^==[^=]/m);
  return end < 0 ? rest : rest.slice(0, end);
}

function rowKind(exit, name) {
  const s = `${exit} ${name}`;
  if (/^\d{2,4}[A-Z]?\b/.test(exit)) return "exit";
  if (/\bL\/B\b|lay-?by|hentian sebelah/i.test(s)) return "layby";
  if (/\bRSA\b|R&R|rest (and|&) service|kawasan rehat/i.test(s)) return "rsa";
  if (/\bT\/P\b|toll plaza|plaza tol/i.test(s)) return "toll";
  if (/\bI\/[CS]\b|interchange|\bexit\b/i.test(s)) return "junction";
  return "other"; // bridges, tunnels, borders: hard to pin down in OSM
}

/** Rows with a KM value from a Wikipedia junction list: [{km, exit, name, kind}]. */
function parseJunctionList(wikitext) {
  const sec = junctionSection(wikitext);
  const rows = [];
  const add = (kmRaw, exitRaw, nameRaw) => {
    const km = parseKm(stripWiki(kmRaw));
    if (km == null) return;
    const exit = stripWiki(exitRaw);
    const name = stripWiki(nameRaw);
    rows.push({ km, exit, name, kind: rowKind(exit, name) });
  };

  // Format 1: {{MYSint|...|km=..|exit=..|name=..|place=..}}
  let i = 0;
  while ((i = sec.indexOf("{{MYSint|", i)) >= 0) {
    let depth = 0;
    let j = i;
    for (; j < sec.length; j++) {
      if (sec.startsWith("{{", j)) { depth++; j++; }
      else if (sec.startsWith("}}", j)) { depth--; j++; if (depth === 0) break; }
    }
    const params = {};
    for (const p of splitTop(sec.slice(i + 9, j - 1))) {
      const eq = p.indexOf("=");
      if (eq > 0) params[p.slice(0, eq).trim()] = p.slice(eq + 1);
    }
    add(params.km, params.exit, params.name || params.place);
    i = j + 1;
  }

  // Format 2: wikitable where the exit column is a "!" cell: km | !exit | name
  for (const rowText of sec.split(/\n\|-[^\n]*/)) {
    const cells = [];
    for (const line of rowText.split("\n")) {
      if (!/^[|!]/.test(line) || /^(\|\}|\{\|)/.test(line)) continue;
      const kind = line[0];
      for (const c of splitTop(line.slice(1), kind === "!" ? "!!" : "||")) {
        const parts = splitTop(c);
        const val = parts.length > 1 && /^\s*[a-z-]+\s*=/i.test(parts[0]) ? parts.slice(1).join("|") : c;
        cells.push({ kind, val });
      }
    }
    const x = cells.findIndex((c, k) => k > 0 && c.kind === "!");
    if (x > 0 && cells[x + 1]) add(cells[x - 1].val, cells[x].val, cells[x + 1].val);
  }
  return rows;
}

const GENERIC = /\b(?:east|west|north|south)bound\b|\(.*?\)|\b(?:i\/c|i\/s|l\/b|rsa|t\/p|toll plaza|plaza tol|interchange|exit|lay-?by|hentian sebelah|kawasan rehat(?: dan rawat)?|rest (?:and|&) service area|petrol station|shell|petronas|bhp|caltex|petron)\b|r&r/gi;
const core = (s) => String(s || "").split(/\s\/\s|,/)[0].replace(GENERIC, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Same place name, word for word (ignoring filler like "Kampung"): "Ipoh" ≠ "Ipoh North". */
const FILLER = new Set(["kampung", "kg", "bandar", "taman", "ladang", "pekan", "hentian", "kawasan"]);
function sameName(a, b) {
  const ta = a.split(" ").filter((w) => w && !FILLER.has(w));
  const tb = b.split(" ").filter((w) => w && !FILLER.has(w));
  if (!ta.length || !tb.length || ta.join("").length < 4) return false;
  return ta.length === tb.length && ta.every((w) => tb.includes(w));
}

/** OSM junctions / toll plazas / R&R / lay-bys along the road, located by the road's ref. */
async function osmFeatures(road) {
  const refRe = `(^|;) ?${road.osmRef} ?($|;)`;
  const q =
    `[out:json][timeout:180];` +
    `way["highway"~"^(motorway|trunk|primary|secondary)$"]["ref"~"${refRe}"](${PENINSULA_BBOX})->.w;` +
    `(node(around.w:120)["highway"="motorway_junction"];` +
    `nwr(around.w:400)["barrier"="toll_booth"];` +
    `nwr(around.w:500)["highway"~"^(services|rest_area)$"];);` +
    `out center tags;`;
  const data = await cachedJson(OVERPASS, { body: "data=" + encodeURIComponent(q), minGapMs: 2000 });
  return (data.elements || []).map((e) => ({
    lat: e.lat ?? e.center?.lat,
    lng: e.lon ?? e.center?.lon,
    ref: e.tags?.ref || "",
    name: e.tags?.name || e.tags?.["name:en"] || e.tags?.["name:ms"] || "",
    kind:
      e.tags?.highway === "motorway_junction" ? "junction"
      : e.tags?.barrier === "toll_booth" ? "toll"
      : "services",
    id: `${e.type} ${e.id}`,
  })).filter((f) => f.lat != null);
}

/** Points of the road's OSM ways closest to the rough ends given in roads.json. */
async function roadEnds(road) {
  const refRe = `(^|;) ?${road.osmRef} ?($|;)`;
  const q = `[out:json][timeout:120];way["highway"~"^(motorway|trunk|primary)$"]["ref"~"${refRe}"](${PENINSULA_BBOX});out geom;`;
  const data = await cachedJson(OVERPASS, { body: "data=" + encodeURIComponent(q), minGapMs: 2000 });
  const pts = (data.elements || []).flatMap((w) => (w.geometry || []).map((g) => ({ lat: g.lat, lng: g.lon })));
  if (pts.length < 2) return null;
  const nearest = ([lat, lng]) => pts.reduce((b, p) => (dist(p, { lat, lng }) < dist(b, { lat, lng }) ? p : b));
  return { low: nearest(road.ends.lowKm), high: nearest(road.ends.highKm) };
}

const exitRefs = (s) => String(s).split(/[^0-9A-Z]+/i).filter((t) => /^\d{2,4}[A-Z]?$/i.test(t)).map((t) => t.toUpperCase());
const refMatch = (ref, refs) => String(ref).split(/[;,/\s]+/).some((t) => refs.includes(t.replace(/^exit/i, "").toUpperCase()));

/** Wikipedia KM rows → anchors, by exit number first, then by name. */
async function wikiAnchors(road) {
  if (!road.wiki) return { anchors: [], rows: 0 };
  const url = `${WIKI_API}?action=parse&format=json&prop=wikitext&redirects=1&page=${encodeURIComponent(road.wiki)}`;
  const page = await cachedJson(url, { minGapMs: 500 });
  const rows = parseJunctionList(page.parse?.wikitext?.["*"] || "");
  if (!rows.length) return { anchors: [], rows: 0 };
  const feats = await osmFeatures(road);

  // Exits shared with another road (e.g. GCE's Rawang South I/C sits on E1): look the
  // numbers up nationally, they are unique in Malaysia.
  const allRefs = rows.filter((r) => r.kind === "exit").flatMap((r) => exitRefs(r.exit));
  const missing = allRefs.filter((x) => !feats.some((f) => f.kind === "junction" && refMatch(f.ref, [x])));
  if (missing.length) {
    const q = `[out:json][timeout:120];node["highway"="motorway_junction"]["ref"~"^(.*;)? ?(${missing.join("|")}) ?(;.*)?$",i](${PENINSULA_BBOX});out;`;
    try {
      const data = await cachedJson(OVERPASS, { body: "data=" + encodeURIComponent(q), minGapMs: 2000 });
      for (const e of data.elements || []) {
        feats.push({ lat: e.lat, lng: e.lon, ref: e.tags?.ref || "", name: e.tags?.name || "", kind: "junction", id: `node ${e.id}` });
      }
    } catch (err) { console.warn(`  ! exit lookup failed: ${err.message.slice(0, 80)}`); }
  }

  const want = { exit: ["junction"], junction: ["junction"], toll: ["toll"], rsa: ["services"], layby: ["services"] };
  const anchors = [];
  for (const r of rows) {
    if (!want[r.kind]) continue;
    let hits = [];
    if (r.kind === "exit") {
      const refs = exitRefs(r.exit);
      hits = feats.filter((f) => f.kind === "junction" && refMatch(f.ref, refs));
    }
    if (!hits.length) {
      const c = core(r.name);
      if (c.length >= 4) {
        const kinds = r.kind === "exit" ? ["junction"] : want[r.kind];
        hits = feats.filter((f) => {
          if (!kinds.includes(f.kind) || !f.name) return false;
          return sameName(c, core(f.name));
        });
      }
    }
    if (!hits.length) continue;
    // Junction nodes / both-side R&Rs scatter around the real point: accept a tight cluster only
    const lat = hits.reduce((s, h) => s + h.lat, 0) / hits.length;
    const lng = hits.reduce((s, h) => s + h.lng, 0) / hits.length;
    const spread = Math.max(...hits.map((h) => dist(h, { lat, lng })));
    if (spread > 1500) continue;
    anchors.push({ km: r.km, lat, lng, key: hits.map((h) => h.id).sort().join(","),
      source: `wikipedia ${r.kind} "${r.name || r.exit}" ↔ osm ${hits.map((h) => h.id).join(",")}` });
  }
  // Several rows on the same OSM features: one place (both sides of an R&R) → average the KM;
  // KMs far apart → the name match was ambiguous, drop them all.
  const groups = new Map();
  for (const a of anchors) groups.set(a.key, [...(groups.get(a.key) || []), a]);
  const out = [];
  for (const g of groups.values()) {
    const kms = g.map((a) => a.km);
    if (Math.max(...kms) - Math.min(...kms) > 1.5) continue;
    out.push({ ...g[0], km: Number((kms.reduce((s, k) => s + k, 0) / kms.length).toFixed(2)) });
  }
  // Short roads whose list only gives the two termini (GCE, LEKAS): pin the lowest and
  // highest KM to the ends of the road's own OSM ways.
  if (out.length < 2 && road.ends) {
    const ends = await roadEnds(road);
    const lo = rows.reduce((m, r) => (r.km < m.km ? r : m));
    const hi = rows.reduce((m, r) => (r.km > m.km ? r : m));
    if (ends && hi.km - lo.km > 5) {
      for (const [r, p] of [[lo, ends.low], [hi, ends.high]]) {
        if (!out.some((a) => Math.abs(a.km - r.km) < 1)) {
          out.push({ km: r.km, lat: p.lat, lng: p.lng, source: `wikipedia terminus "${r.name}" ↔ end of OSM ${road.osmRef} ways` });
        }
      }
    }
  }
  return { anchors: out, rows: rows.length };
}

/** Drop anchors that contradict their KM neighbours (wrong road, typo). */
function cleanAnchors(list) {
  // Merge duplicates (both carriageways often carry the same KM)
  let a = [...list].sort((x, y) => x.km - y.km);
  let changed = true;
  while (changed && a.length > 2) {
    changed = false;
    for (let i = 0; i < a.length; i++) {
      const nb = [a[i - 1], a[i + 1]].filter(Boolean);
      const bad = nb.length && nb.every((n) => {
        const dk = Math.abs(n.km - a[i].km) * 1000;
        const dd = dist(n, a[i]);
        if (dd > dk * 1.25 + 400) return true; // straight line can't be much longer than road distance
        return dk > 20000 && dd < dk / 3; // nor that much shorter (different KM numbering)
      });
      if (bad) {
        a.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return a;
}

async function osrmRoute(from, to) {
  const url =
    `${OSRM}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}` +
    `?overview=full&geometries=geojson&continue_straight=true`;
  const d = await cachedJson(url, { minGapMs: 300 });
  const r = d.routes?.[0];
  if (!r) return null;
  return {
    distance: r.distance,
    points: r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
  };
}

async function osrmNearest(p, n = 3) {
  const url = `${OSRM}/nearest/v1/driving/${p.lng},${p.lat}?number=${n}`;
  const d = await cachedJson(url, { minGapMs: 300 });
  return (d.waypoints || []).map((w) => ({ lat: w.location[1], lng: w.location[0], name: w.name }));
}

/**
 * Route from a to b that follows the road (ratio road/KM ≈ 1).
 * If the first try loops (snapped to the other carriageway), try other snap points.
 */
async function routeAlong(a, b, expectedM) {
  const ratio = (r) => r.distance / Math.max(1, expectedM);
  let best = await osrmRoute(a, b);
  const good = (r) => r && ratio(r) > 0.93 && ratio(r) < 1.12;
  if (good(best) || expectedM < 300) return best;
  const [ca, cb] = await Promise.all([osrmNearest(a), osrmNearest(b)]);
  for (const x of [a, ...ca]) {
    for (const y of [b, ...cb]) {
      const r = await osrmRoute(x, y);
      if (!r) continue;
      if (!best || Math.abs(ratio(r) - 1) < Math.abs(ratio(best) - 1)) best = r;
      if (good(best)) return best;
    }
  }
  return best;
}

async function geocode(q) {
  const url = `${NOMINATIM}?format=json&limit=1&countrycodes=my&q=${encodeURIComponent(q)}`;
  const d = await cachedJson(url, { minGapMs: 1100 });
  return d[0] ? { lat: Number(d[0].lat), lng: Number(d[0].lon), label: d[0].display_name } : null;
}

/* ---------------- list parsing ---------------- */

function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cur = "";
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') q = !q;
      else if (c === "," && !q) {
        cells.push(cur);
        cur = "";
      } else cur += c;
    }
    cells.push(cur);
    rows.push(cells.map((s) => s.trim()));
  }
  const [head, ...body] = rows;
  const idx = (n) => head.findIndex((h) => h.toLowerCase().startsWith(n));
  return body.map((r) => ({
    state: r[idx("state")] || "",
    road: r[idx("road")] || r[idx("highway")] || "",
    km: parseKm(r[idx("km")] ?? r[idx("location")]),
    direction: r[idx("direction")] || "",
  }));
}

/** "PLUS (Rawang – Bukit Beruntung)" → ["Rawang", "Bukit Beruntung"] */
function hintPlaces(entry) {
  const m = entry.road.match(/\(([^)]+)\)/);
  const raw = m ? m[1] : entry.road.includes("–") || entry.road.includes(" - ") ? entry.road : "";
  return raw
    .split(/\s*[–-]\s*|,\s*/)
    .map((s) => s.replace(/\b(tunnel|terowong)\b/i, "").trim())
    .filter((s) => s && !/^(PLUS|LPT\d?|ELITE|LEKAS|GCE)$/i.test(s));
}

function pickRoad(roads, entry) {
  for (const [key, r] of Object.entries(roads)) {
    if (!new RegExp(r.match, "i").test(entry.road)) continue;
    if (r.states && !r.states.some((s) => s.toLowerCase() === entry.state.toLowerCase())) continue;
    return { key, ...r };
  }
  return null;
}

/* ---------------- placement ---------------- */

/** Which way do KM numbers grow here? Returns "increasing"/"decreasing" for a direction label. */
async function resolveDirections(label, road, lo, hi) {
  const parts = label.split(/\s*(?:&|and|\/)\s*/i).map((s) => s.trim()).filter(Boolean);
  const out = new Map(); // dir -> label
  const add = (dir, label) => { if (!out.has(dir)) out.set(dir, label); };
  for (const p of parts) {
    if (/both/i.test(p)) {
      add("increasing", "KM up");
      add("decreasing", "KM down");
      continue;
    }
    const compass = p.match(/^(north|south|east|west)/i)?.[1]?.toLowerCase();
    if (compass) {
      // Compare the two bracketing anchors: where does the higher KM lie?
      const dLat = hi.lat - lo.lat;
      const dLng = hi.lng - lo.lng;
      const incDir =
        Math.abs(dLat) >= Math.abs(dLng) ? (dLat > 0 ? "north" : "south") : dLng > 0 ? "east" : "west";
      const opposite = { north: "south", south: "north", east: "west", west: "east" };
      if (compass === incDir) add("increasing", p);
      else if (compass === opposite[incDir]) add("decreasing", p);
      else {
        // e.g. "Northbound" on a road that runs east–west here: use the minor axis
        const minor = Math.abs(dLat) >= Math.abs(dLng) ? (dLng > 0 ? "east" : "west") : dLat > 0 ? "north" : "south";
        add(compass === minor ? "increasing" : "decreasing", p);
      }
      continue;
    }
    const towards = p.match(/towards?\s+(.+)/i)?.[1] || p.match(/^arah\s+(.+)/i)?.[1];
    if (towards) {
      const override = road.towards?.[towards];
      if (override) {
        add(override, p);
        continue;
      }
      const g = await geocode(`${towards}, Malaysia`);
      if (!g) throw new Error(`Can't find "${towards}" to work out direction`);
      add(dist(g, hi) < dist(g, lo) ? "increasing" : "decreasing", p);
      continue;
    }
    throw new Error(`Unknown direction "${p}"`);
  }
  return [...out].map(([dir, label]) => ({ dir, label }));
}

function bracket(anchors, km, dirWanted) {
  // Prefer anchors on the wanted carriageway when roads.json says which one they're on
  const pool = anchors.filter((a) => !a.dir || a.dir === dirWanted);
  const use = pool.length >= 2 ? pool : anchors;
  let lo = null;
  let hi = null;
  for (const a of use) {
    if (a.km <= km && (!lo || a.km > lo.km)) lo = a;
    if (a.km >= km && (!hi || a.km < hi.km)) hi = a;
  }
  if (lo && hi && lo !== hi) return { lo, hi, mode: "interpolate" };
  if (lo && hi && lo === hi) {
    // Exact anchor: still need a neighbour for direction
    const other = use.filter((a) => a !== lo).sort((x, y) => Math.abs(x.km - km) - Math.abs(y.km - km))[0];
    return other.km < lo.km
      ? { lo: other, hi: lo, mode: "exact" }
      : { lo, hi: other, mode: "exact" };
  }
  // Extrapolate from the two nearest on one side
  const side = use.filter(Boolean).sort((x, y) => Math.abs(x.km - km) - Math.abs(y.km - km));
  const [n1, n2] = side;
  if (!n1 || !n2) return null;
  return n1.km < n2.km ? { lo: n1, hi: n2, mode: "extrapolate" } : { lo: n2, hi: n1, mode: "extrapolate" };
}

/** Place KM `km` on carriageway `dir` ("increasing" | "decreasing"). */
async function place(road, anchors, km, dir) {
  const b = bracket(anchors, km, dir);
  if (!b) return { error: "fewer than 2 anchors on this road" };
  const { lo, hi, mode } = b;
  const spanKm = hi.km - lo.km;
  // Route both carriageways. The one whose length best matches the KM gap is
  // the reliable reference (the other may have wandered off the road).
  const routes = {
    increasing: await routeAlong(lo, hi, spanKm * 1000),
    decreasing: await routeAlong(hi, lo, spanKm * 1000),
  };
  const ratioOf = (d) => (routes[d] ? routes[d].distance / (spanKm * 1000) : Infinity);
  const refDir =
    Math.abs(ratioOf("increasing") - 1) <= Math.abs(ratioOf("decreasing") - 1) ? "increasing" : "decreasing";
  const r = routes[refDir];
  if (!r) return { error: "no route between anchors" };
  const scale = ratioOf(refDir); // road metres per sign metre
  let point;
  let extraM = 0;
  let carriageway = dir;

  if (mode !== "extrapolate" || (km >= lo.km && km <= hi.km)) {
    const fromKm = refDir === "increasing" ? lo.km : hi.km;
    const d = Math.abs(km - fromKm) * 1000 * scale;
    point = pointAt(r.points, d);
    if (refDir !== dir) {
      // Step across to the wanted carriageway if its route runs alongside here
      const other = routes[dir] ? nearestOn(routes[dir].points, point) : null;
      if (other && other.dist <= 150) point = other.point;
      else carriageway = `${refDir} (other side not found within 150 m)`;
    }
  } else {
    // Beyond the anchors: continue along the road towards the configured end
    const beyondHigh = km > hi.km;
    const start = beyondHigh ? hi : lo;
    const endPt = beyondHigh ? road.ends.highKm : road.ends.lowKm;
    const goingUp = beyondHigh; // travelling towards higher KM numbers
    extraM = Math.abs(km - start.km) * 1000;
    const leg =
      (dir === "increasing") === goingUp
        ? await osrmRoute(start, { lat: endPt[0], lng: endPt[1] })
        : await osrmRoute({ lat: endPt[0], lng: endPt[1] }, start);
    if (!leg) return { error: "no route for extrapolation" };
    const d = (dir === "increasing") === goingUp ? extraM * scale : leg.distance - extraM * scale;
    point = pointAt(leg.points, d);
  }
  return {
    point,
    mode,
    lo,
    hi,
    spanKm,
    ratio: scale,
    otherRatio: ratioOf(refDir === "increasing" ? "decreasing" : "increasing"),
    carriageway,
    extrapolateKm: extraM / 1000,
  };
}

/** Closest point on a polyline (flat-earth per segment; fine at road scale). */
function nearestOn(pts, p) {
  let best = { dist: Infinity, point: null };
  const kx = 111320 * Math.cos(rad(p.lat));
  const ky = 110540;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const bx = (b.lng - a.lng) * kx;
    const by = (b.lat - a.lat) * ky;
    const px = (p.lng - a.lng) * kx;
    const py = (p.lat - a.lat) * ky;
    const L2 = bx * bx + by * by;
    const t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0;
    const q = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    const d = dist(p, q);
    if (d < best.dist) best = { dist: d, point: q };
  }
  return best;
}

function grade(res, hintKm) {
  const issues = [];
  if (res.ratio < 0.95 || res.ratio > 1.08) issues.push(`route/KM ratio ${res.ratio.toFixed(2)}`);
  if (res.mode === "extrapolate") issues.push(`extrapolated ${res.extrapolateKm.toFixed(1)} km past last anchor`);
  if (hintKm != null && hintKm > 15) issues.push(`${hintKm.toFixed(0)} km from named place`);
  let c = "high";
  if (res.spanKm > 40 || (res.mode === "extrapolate" && res.extrapolateKm > 2)) c = "medium";
  if (issues.some((s) => /ratio|from named/.test(s)) || res.extrapolateKm > 25) c = "low";
  return { confidence: c, issues };
}

/* ---------------- main ---------------- */

/**
 * Drive between neighbouring anchors: the road distance should match the KM difference.
 * An anchor whose spans on both sides disagree (one too long, one too short) is misplaced
 * or has a wrong KM in the source → drop it. Trusted anchors (with a known carriageway) stay.
 */
async function routeCheck(list) {
  const a = [...list];
  const lenCache = new Map();
  const span = async (x, y) => {
    const k = `${x.lat},${x.lng}|${y.lat},${y.lng}`;
    if (!lenCache.has(k)) {
      const exp = Math.abs(y.km - x.km) * 1000;
      const r1 = await routeAlong(x, y, exp);
      const r2 = await routeAlong(y, x, exp);
      const ds = [r1?.distance, r2?.distance].filter((v) => v != null);
      const d = ds.length ? ds.sort((p, q) => Math.abs(p - exp) - Math.abs(q - exp))[0] : Infinity;
      lenCache.set(k, d / 1000 - Math.abs(y.km - x.km)); // km too long (+) / too short (−)
      if (process.env.DEBUG_SPANS) console.log(`    span KM ${x.km}→${y.km}: road ${(d / 1000).toFixed(1)} km (${(d / 1000 - Math.abs(y.km - x.km)).toFixed(1)})`);
    }
    return lenCache.get(k);
  };
  const tol = (x, y) => 1.2 + 0.06 * Math.abs(y.km - x.km); // interchange points are ~1 km fuzzy
  for (let round = 0; round < 20; round++) {
    let worst = null;
    for (let i = 1; i < a.length - 1; i++) {
      if (a[i].dir) continue;
      const e1 = await span(a[i - 1], a[i]);
      const e2 = await span(a[i], a[i + 1]);
      const bad1 = Math.abs(e1) > tol(a[i - 1], a[i]);
      const bad2 = Math.abs(e2) > tol(a[i], a[i + 1]);
      if (bad1 && bad2 && Math.sign(e1) !== Math.sign(e2)) {
        const score = Math.min(Math.abs(e1), Math.abs(e2));
        if (!worst || score > worst.score) worst = { i, score };
      }
    }
    if (!worst) break;
    a.splice(worst.i, 1);
  }
  return a;
}

async function loadAnchors(road) {
  let osm = [];
  try {
    osm = await osmAnchors(road);
  } catch (err) {
    console.warn(`  ! ${road.key}: OSM KM markers unavailable (${err.message})`);
  }
  let wiki = { anchors: [], rows: 0 };
  try {
    wiki = await wikiAnchors(road);
  } catch (err) {
    console.warn(`  ! ${road.key}: Wikipedia interchanges unavailable (${err.message})`);
  }
  const raw = [...osm, ...wiki.anchors, ...(road.anchors || [])];
  const all = await routeCheck(cleanAnchors(raw));
  return { all, osmCount: osm.length, wikiCount: wiki.anchors.length, wikiRows: wiki.rows, dropped: raw.filter((x) => !all.includes(x)) };
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync(path.join(HERE, "roads.json"), "utf8")).roads;
  const entries = parseCsv(fs.readFileSync(INPUT, "utf8"));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const anchorCache = {};
  const getAnchors = async (road) => {
    if (!anchorCache[road.key]) {
      process.stdout.write(`Loading anchors for ${road.key}… `);
      anchorCache[road.key] = await loadAnchors(road);
      const a = anchorCache[road.key].all;
      const c = anchorCache[road.key];
      console.log(`${a.length} usable (${c.osmCount} OSM KM markers, ${c.wikiCount} of ${c.wikiRows} Wikipedia rows located)` +
        (a.length ? `, KM ${a[0].km}–${a[a.length - 1].km}` : ""));
      if (FLAG_ANCHORS) {
        for (const x of a) console.log(`    KM ${x.km}	${x.lat.toFixed(5)},${x.lng.toFixed(5)}	${x.source || ""}`);
        for (const x of c.dropped) console.log(`    (dropped) KM ${x.km}	${x.lat.toFixed(5)},${x.lng.toFixed(5)}	${x.source || ""}`);
      }
    }
    return anchorCache[road.key].all;
  };

  if (FLAG_VALIDATE) return validate(cfg, getAnchors);
  if (FLAG_ANCHORS) {
    for (const [key, r] of Object.entries(cfg)) await getAnchors({ key, ...r });
    return;
  }

  const cameras = [];
  const report = [];
  for (const e of entries) {
    const tag = `${e.road} KM ${e.km} ${e.direction}`;
    const road = pickRoad(cfg, e);
    if (!road || e.km == null) {
      console.log(`✗ ${tag}: ${!road ? "no road definition matches" : "no KM"}`);
      report.push({ ...e, status: "skipped", note: !road ? "no road match" : "no km" });
      continue;
    }
    const anchors = await getAnchors(road);
    const probe = bracket(anchors, e.km, "increasing");
    if (!probe) {
      console.log(`✗ ${tag}: ${road.key} has fewer than 2 anchors — add some to roads.json`);
      report.push({ ...e, roadKey: road.key, status: "skipped", note: "needs anchors" });
      continue;
    }
    let dirs;
    try {
      dirs = await resolveDirections(e.direction, road, probe.lo, probe.hi);
    } catch (err) {
      console.log(`✗ ${tag}: ${err.message}`);
      report.push({ ...e, roadKey: road.key, status: "skipped", note: err.message });
      continue;
    }

    // Sanity reference: the place named in the list
    const places = hintPlaces(e);
    const hints = [];
    for (const p of places) {
      const g = await geocode(`${p}, ${e.state}, Malaysia`);
      if (g) hints.push({ name: p, ...g });
    }

    for (const { dir, label } of dirs) {
      const res = await place(road, anchors, e.km, dir);
      if (res.error) {
        console.log(`✗ ${tag} [${dir}]: ${res.error}`);
        report.push({ ...e, roadKey: road.key, carriageway: dir, status: "failed", note: res.error });
        continue;
      }
      const hintKm = hints.length ? Math.min(...hints.map((h) => dist(h, res.point))) / 1000 : null;
      const g = grade(res, hintKm);
      // Way off: the list's KM must count from a different origin than our anchors
      if ((hintKm != null && hintKm > 40) || res.extrapolateKm > 30 || !Number.isFinite(res.ratio)) {
        const why = `rejected: ${g.issues.join("; ")} — the list's KM probably uses a different origin`;
        console.log(`✗ ${tag} [${dir}]: ${why}`);
        report.push({ ...e, roadKey: road.key, carriageway: dir, status: "rejected", note: why });
        continue;
      }
      const nicePlace = places[0] ? ` (${places[0]})` : "";
      const cam = {
        id: `km_${road.key}_${e.km}_${dir}`.replace(/[^a-z0-9_.]/gi, "_"),
        name: `${road.label} KM ${e.km}${nicePlace} · ${label}`,
        lat: Number(res.point.lat.toFixed(6)),
        lng: Number(res.point.lng.toFixed(6)),
        note: `Estimated from KM ${e.km} (${g.confidence} confidence, anchors KM ${res.lo.km}–${res.hi.km})`,
        road: road.name,
        km: e.km,
        direction: label,
        carriageway: res.carriageway,
        state: e.state,
        confidence: g.confidence,
      };
      cameras.push(cam);
      report.push({
        ...e,
        roadKey: road.key,
        carriageway: res.carriageway,
        lat: cam.lat,
        lng: cam.lng,
        status: "ok",
        confidence: g.confidence,
        mode: res.mode,
        anchors: `${res.lo.km}–${res.hi.km}`,
        ratio: res.ratio.toFixed(3),
        hintKm: hintKm == null ? "" : hintKm.toFixed(1),
        note: g.issues.join("; "),
      });
      const mark = g.confidence === "high" ? "✓" : g.confidence === "medium" ? "~" : "!";
      console.log(
        `${mark} ${tag} [${dir}] → ${cam.lat}, ${cam.lng}  ${g.confidence}` +
          (hintKm != null ? ` · ${hintKm.toFixed(1)} km from ${places.join("/")}` : "") +
          (g.issues.length ? ` · ${g.issues.join("; ")}` : "")
      );
    }
  }

  writeOutputs(cameras, report);
}

async function validate(cfg, getAnchors) {
  console.log("Leave-one-out check: hide each anchor, recompute it from the others.\n");
  for (const [key, r] of Object.entries(cfg)) {
    const road = { key, ...r };
    const anchors = await getAnchors(road);
    if (anchors.length < 3) {
      console.log(`  ${key}: not enough anchors to validate\n`);
      continue;
    }
    // Sample up to 8 interior anchors spread along the road
    const interior = anchors.slice(1, -1);
    const step = Math.max(1, Math.floor(interior.length / 8));
    const sample = interior.filter((_, i) => i % step === 0).slice(0, 8);
    const errs = [];
    for (const t of sample) {
      const rest = anchors.filter((a) => a !== t);
      const tries = [];
      for (const dir of t.dir ? [t.dir] : ["increasing", "decreasing"]) {
        const res = await place(road, rest, t.km, dir);
        if (!res.error) tries.push({ err: dist(res.point, t), span: res.spanKm });
      }
      if (!tries.length) continue;
      const best = tries.sort((a, b) => a.err - b.err)[0];
      errs.push(best.err);
      console.log(`  ${key} KM ${t.km}: off by ${Math.round(best.err)} m (anchors ${best.span.toFixed(1)} km apart)`);
    }
    if (errs.length) {
      errs.sort((a, b) => a - b);
      console.log(`  ${key}: median ${Math.round(errs[Math.floor(errs.length / 2)])} m, worst ${Math.round(errs[errs.length - 1])} m\n`);
    }
  }
}

function writeOutputs(cameras, report) {
  fs.writeFileSync(path.join(OUT_DIR, "cameras.json"), JSON.stringify(cameras, null, 2));
  const cols = ["state", "road", "km", "direction", "roadKey", "carriageway", "lat", "lng", "status", "confidence", "mode", "anchors", "ratio", "hintKm", "note"];
  const csv = [cols.join(",")]
    .concat(report.map((r) => cols.map((c) => `"${String(r[c] ?? "").replace(/"/g, '""')}"`).join(",")))
    .join("\n");
  fs.writeFileSync(path.join(OUT_DIR, "report.csv"), csv);
  fs.writeFileSync(path.join(OUT_DIR, "preview.html"), previewHtml(cameras));
  const by = (c) => cameras.filter((x) => x.confidence === c).length;
  console.log(
    `\n${cameras.length} camera points written (${by("high")} high, ${by("medium")} medium, ${by("low")} low confidence).` +
      `\n  ${path.relative(process.cwd(), path.join(OUT_DIR, "cameras.json"))}  ← import in the app (Menu → Cameras → Import JSON)` +
      `\n  ${path.relative(process.cwd(), path.join(OUT_DIR, "report.csv"))}` +
      `\n  ${path.relative(process.cwd(), path.join(OUT_DIR, "preview.html"))}  ← open in a browser to check`
  );
}

function previewHtml(cameras) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>KM → GPS preview</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
<style>html,body,#m{height:100%;margin:0;font-family:system-ui,sans-serif}
.k{position:absolute;z-index:999;top:10px;right:10px;background:#fff;padding:8px 10px;border-radius:8px;box-shadow:0 2px 8px #0003;font-size:13px}
.k i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}</style></head>
<body><div id="m"></div><div class="k"><div><i style="background:#16a34a"></i>high</div><div><i style="background:#f59e0b"></i>medium</div><div><i style="background:#dc2626"></i>low</div></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
const cams=${JSON.stringify(cameras)};
const col={high:"#16a34a",medium:"#f59e0b",low:"#dc2626"};
const m=L.map("m");L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:"&copy; OpenStreetMap"}).addTo(m);
const esc=s=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
cams.forEach(c=>L.circleMarker([c.lat,c.lng],{radius:7,color:"#fff",weight:2,fillColor:col[c.confidence],fillOpacity:1}).addTo(m)
 .bindPopup("<b>"+esc(c.name)+"</b><br>"+esc(c.note)+"<br>"+c.lat+", "+c.lng+'<br><a target="_blank" href="https://www.google.com/maps?q=&layer=c&cbll='+c.lat+","+c.lng+'">Street View</a>'));
if(cams.length)m.fitBounds(cams.map(c=>[c.lat,c.lng]),{padding:[30,30]});else m.setView([4,102],7);
</script></body></html>`;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
