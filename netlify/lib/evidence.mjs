// Record system (records/1): every screenshot, crop, skim sheet and HUD strip is filed like evidence.
//
// File name   <GAME>_<seq>_t<videotime>_<category>_<region>.jpg   e.g. G02_0042_t0123.4_decision_troops.jpg
//   seq       exhibit number, 4+ digits, in the order items reached the site. Never reused or renumbered.
//   region    "full" for the whole frame, the profile region id for a crop, "sheet" for a skim sheet, "hud" for a HUD strip.
//
// Blob keys
//   exhibit/<game>/<seq>        the number claim: {ref, kind, at, status}. Written with onlyIfNew, so two uploads
//                               can never hold the same number. A claim that loses a race is kept as "void".
//   exref/<game>/<ref>          item -> its exhibit number (makes numbering idempotent for retries)
//   custody/<game>/<seq>_<rg>   chain-of-custody record for one file (see RECORD_FIELDS)
//   evstate/<game>              {upgradedAt}: the one-time numbering of older items is finished
import { createHash } from "node:crypto";
import { store, listCaptures, getSkimIndex, getJSON, listGames, listItems } from "./store.mjs";

export const RECORDS_VERSION = "records/1";
const pad = (n) => String(n).padStart(4, "0");
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export const sha256 = (buf) => createHash("sha256").update(Buffer.from(buf)).digest("hex");
export const slug = (s, def = "x") => (String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || def);
const regionSlug = (s) => String(s || "").replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "region";

// Video time to 0.1 s, 4-digit seconds: 123.44 -> t0123.4
export function vtime(t) {
  const [i, d] = (Math.round((+t || 0) * 10) / 10).toFixed(1).split(".");
  return "t" + i.padStart(4, "0") + "." + d;
}
export const fileName = (game, seq, t, category, region) => `${game}_${pad(seq)}_${vtime(t)}_${slug(category, "item")}_${regionSlug(region)}.jpg`;
export const exhibitId = (game, seq) => `${game}_${pad(seq)}`;

// Military date-time group, Zulu: 011210Z DEC 26
export function dtg(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(d.getUTCDate())}${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}Z ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
}
const WHO = { auto: "auto", claude: "Claude", you: "Terrell", terrell: "Terrell" };
export const who = (by) => WHO[String(by || "auto").toLowerCase()] || "auto";

// Width and height from a JPEG's SOF marker (no image library needed).
export function jpegSize(buf) {
  const b = new Uint8Array(buf); let i = 2;
  if (b[0] !== 0xff || b[1] !== 0xd8) return { w: 0, h: 0 };
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + len;
  }
  return { w: 0, h: 0 };
}

// ---------- exhibit numbers ----------
async function maxSeq(game) {
  const { blobs } = await store().list({ prefix: `exhibit/${game}/` });
  let m = 0; for (const b of blobs) { const n = parseInt(b.key.split("/").pop(), 10); if (n > m) m = n; }
  return m;
}
// Give an item (ref) its exhibit number. Same ref -> same number, always.
export async function assignExhibit(game, ref, kind) {
  const s = store();
  const have = await s.get(`exref/${game}/${ref}`, { type: "json" });
  if (have?.seq) return have.seq;
  let n = (await maxSeq(game)) + 1, claimed = 0;
  for (let k = 0; k < 200; k++, n++) {
    const r = await s.setJSON(`exhibit/${game}/${pad(n)}`, { ref, kind, at: new Date().toISOString(), status: "active" }, { onlyIfNew: true });
    if (r?.modified === undefined) throw new Error("Storage does not support conditional writes");
    if (r.modified) { claimed = n; break; }
  }
  if (!claimed) throw new Error("Could not claim an exhibit number");
  const w = await s.setJSON(`exref/${game}/${ref}`, { seq: claimed }, { onlyIfNew: true });
  if (!w.modified) { // another request numbered this same item first: keep its number, void ours (never reused)
    const win = await s.get(`exref/${game}/${ref}`, { type: "json" });
    await s.setJSON(`exhibit/${game}/${pad(claimed)}`, { ref, kind, at: new Date().toISOString(), status: "void" });
    await s.setJSON(`custody/${game}/${pad(claimed)}_void`, { exhibit: exhibitId(game, claimed), seq: claimed, game, region: "void", kind, ref, status: "void",
      note: `Number claimed twice for the same item; item kept ${exhibitId(game, win.seq)}. Number retired, never reused.`, recordedAt: new Date().toISOString(), records: RECORDS_VERSION });
    return win.seq;
  }
  return claimed;
}

// ---------- custody records ----------
export const RECORD_FIELDS = ["exhibit", "file", "game", "seq", "region", "kind", "status", "t", "clock", "category", "reasons", "by", "priority", "run", "protocol",
  "dtg", "capturedAt", "videoFp", "source", "sha256", "w", "h", "bytes", "ref", "key", "parent", "note", "recordedAt", "records"];

async function putRecord(game, seq, region, rec, overwrite = false) {
  const key = `custody/${game}/${pad(seq)}_${regionSlug(region)}`;
  const full = { ...rec, exhibit: exhibitId(game, seq), game, seq, region: regionSlug(region), records: RECORDS_VERSION, recordedAt: new Date().toISOString() };
  const r = await store().setJSON(key, full, overwrite ? {} : { onlyIfNew: true });
  return r.modified ? full : await store().get(key, { type: "json" });
}
export const getRecord = (game, seq, region) => getJSON(`custody/${game}/${pad(seq)}_${regionSlug(region)}`);

const fmtClock = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return String(m).padStart(2, "0") + ":" + s.toFixed(1).padStart(4, "0"); };
// A Build's before / after-check shots carry the phase in their name: ..._build-before_full.jpg
const catName = (m) => (m.phase === "before" || m.phase === "after" ? `${m.category}-${m.phase}` : m.category);
const baseFromMeta = (m) => ({ t: +m.t || 0, clock: m.clock || fmtClock(+m.t || 0), category: m.category || "sweep", reasons: (m.reasons || []).join("+"), by: who(m.by),
  priority: m.priority ?? null, run: m.run || "", protocol: m.protocol || "", videoFp: m.videoFp || "", source: m.source || "",
  momentId: m.momentId || "", phase: m.phase || "" });

// Full frame of a capture. meta is the clean capture meta (t, category, by, ...).
export async function recordCapture(game, id, seq, meta, buf, capturedAt, note = "") {
  const t = +meta.t || 0, sz = meta.w ? { w: meta.w, h: meta.h } : jpegSize(buf);
  return putRecord(game, seq, "full", { ...baseFromMeta(meta), file: fileName(game, seq, t, catName(meta), "full"), kind: "capture", status: "active",
    dtg: dtg(capturedAt), capturedAt, sha256: sha256(buf), w: sz.w, h: sz.h, bytes: buf.byteLength, ref: id, key: `cap/${game}/${id}/full.jpg`, parent: "", note });
}
export async function recordCrop(game, id, seq, meta, region, buf, capturedAt, note = "") {
  const t = +meta.t || 0, sz = jpegSize(buf);
  return putRecord(game, seq, region, { ...baseFromMeta(meta), file: fileName(game, seq, t, catName(meta), region), kind: "crop", status: "active",
    dtg: dtg(capturedAt), capturedAt, sha256: sha256(buf), w: sz.w, h: sz.h, bytes: buf.byteLength, ref: id, key: `cap/${game}/${id}/crop-${region}.jpg`,
    parent: exhibitId(game, seq) + " full", note });
}
// Skim sheets and HUD strips can be redone, which replaces the stored image. The new image gets a new exhibit
// number and the old record is marked superseded (its hash shows which image it was).
async function recordSeries(game, kind, n, buf, info, capturedAt, note = "") {
  const s = store(), hash = sha256(buf);
  const seq = await assignExhibit(game, `${kind}-${n}-${hash.slice(0, 12)}`, kind);
  const region = kind === "skim" ? "sheet" : "hud", category = kind === "skim" ? "skim" : "hud";
  const sz = jpegSize(buf);
  const rec = await putRecord(game, seq, region, { t: info.t, clock: fmtClock(info.t), category, reasons: info.why || "", by: "auto", priority: null, run: info.run || "",
    protocol: info.protocol || "", videoFp: info.videoFp || "", source: info.source || "", file: fileName(game, seq, info.t, category, region), kind, status: "active",
    dtg: dtg(capturedAt), capturedAt, sha256: hash, w: sz.w, h: sz.h, bytes: buf.byteLength, ref: `${kind} ${n}`, key: info.key, parent: "", note });
  const ptrKey = `exref/${game}/${kind}-${n}`, prev = await s.get(ptrKey, { type: "json" });
  if (prev?.seq && prev.seq !== seq) {
    const old = await getRecord(game, prev.seq, region);
    if (old && old.status === "active") await putRecord(game, prev.seq, region, { ...old, status: "superseded", note: `${old.note ? old.note + " " : ""}Image replaced by ${rec.exhibit} (redone).` }, true);
  }
  await s.setJSON(ptrKey, { seq, sha256: hash });
  return rec;
}
export const recordSkim = (game, n, buf, idx, capturedAt, extra = {}) =>
  recordSeries(game, "skim", n, buf, { t: n * (idx?.perSheet || 30) / (idx?.fps || 1), why: `1 fps contact sheet ${n}, ${idx?.perSheet || 30} frames`,
    key: `skim/${game}/s${pad(n)}.jpg`, ...extra }, capturedAt);
export const recordHud = (game, n, buf, info, capturedAt) =>
  recordSeries(game, "hud", n, buf, { t: info.t0, why: `HUD every ${info.every || 1} s, ${info.count || 0} crops from ${fmtClock(info.t0)}`,
    key: `hud/${game}/b${pad(n)}.jpg`, protocol: info.protocol, videoFp: info.videoFp, source: info.source, run: info.run }, capturedAt);

// ---------- reading ----------
export async function listEvidence(game) {
  const s = store(), { blobs } = await s.list({ prefix: `custody/${game}/` }), out = [];
  for (let i = 0; i < blobs.length; i += 25) {
    const part = await Promise.all(blobs.slice(i, i + 25).map((b) => s.get(b.key, { type: "json" })));
    part.forEach((r) => r && out.push(r));
  }
  const rk = (r) => (r.region === "full" || r.region === "sheet" || r.region === "hud" ? "" : r.region);
  return out.sort((a, b) => a.seq - b.seq || rk(a).localeCompare(rk(b)));
}
const CSV_COLS = [["exhibit", "exhibit"], ["file_name", "file"], ["game", "game"], ["seq", "seq"], ["region", "region"], ["kind", "kind"], ["status", "status"],
  ["video_time_s", "t"], ["video_clock", "clock"], ["category", "category"], ["reasons", "reasons"], ["placed_by", "by"], ["priority", "priority"], ["run", "run"],
  ["protocol", "protocol"], ["capture_dtg", "dtg"], ["captured_at_utc", "capturedAt"], ["video_fingerprint", "videoFp"], ["source_file", "source"],
  ["sha256", "sha256"], ["width_px", "w"], ["height_px", "h"], ["bytes", "bytes"], ["ref", "ref"], ["moment_id", "momentId"], ["phase", "phase"], ["parent", "parent"], ["note", "note"], ["records", "records"]];
const esc = (v) => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
// laneByMoment (optional, {momentId: custom lane name}): adds a "custom_lane" column, only for games that have custom lanes
export function toCSV(recs, laneByMoment) {
  const cols = laneByMoment ? [...CSV_COLS, ["custom_lane", "__lane"]] : CSV_COLS;
  return [cols.map((c) => c[0]).join(","), ...recs.map((r) => cols.map(([, k]) => esc(k === "__lane" ? (laneByMoment[r.momentId] || "") : r[k])).join(","))].join("\r\n") + "\r\n";
}
// Look a file up by its forensic name and return {rec, buf}.
export async function getEvidenceFile(game, name) {
  const m = String(name).match(/^([A-Za-z0-9_-]+?)_(\d{4,})_t\d+\.\d_[a-z0-9-]+_([A-Za-z0-9-]+)\.jpg$/);
  if (!m || m[1] !== game) return null;
  const rec = await getRecord(game, parseInt(m[2], 10), m[3]);
  if (!rec || rec.file !== name || !rec.key) return null;
  const buf = await store().get(rec.key, { type: "arrayBuffer" });
  return buf ? { rec, buf } : null;
}

// ---------- one-time upgrade: number everything saved before the record system, in video-time order ----------
// Works in slices so each call stays inside the function time limit; call again until remaining is 0.
export async function upgradeGame(game, budgetMs = 6000) {
  const s = store(), start = Date.now();
  if (await s.get(`evstate/${game}`, { type: "json" })) return { done: true, numbered: 0, remaining: 0 };
  const caps = await listCaptures(game), skim = await getSkimIndex(game);
  const fps = (await s.list({ prefix: "fp/" })).blobs;
  let videoFp = "";
  for (let i = 0; i < fps.length && !videoFp; i += 25) {
    const part = await Promise.all(fps.slice(i, i + 25).map((b) => s.get(b.key, { type: "json" })));
    part.forEach((v, k) => { if (!videoFp && v?.game === game) videoFp = fps[i + k].key.slice(3); });
  }
  const todo = [];
  for (const c of caps) todo.push({ t: +c.t || 0, o: 0, kind: "capture", c });
  for (let n = 0; n < (skim?.sheets || 0); n++) todo.push({ t: n * (skim.perSheet || 30) / (skim.fps || 1), o: 1, kind: "skim", n });
  todo.sort((a, b) => a.t - b.t || a.o - b.o || String(a.c?.id || "").localeCompare(String(b.c?.id || "")));
  let numbered = 0, remaining = 0;
  const NOTE = "Numbered by the one-time records upgrade; capture time is the upload time.";
  for (const it of todo) {
    if (it.kind === "capture") {
      const { c } = it;
      if ((await s.get(`exref/${game}/cap-${c.id}`, { type: "json" })) && c.seq) continue;
      if (Date.now() - start > budgetMs) { remaining++; continue; }
      const buf = await s.get(`cap/${game}/${c.id}/full.jpg`, { type: "arrayBuffer" });
      if (!buf) continue;
      const seq = await assignExhibit(game, `cap-${c.id}`, "capture");
      const at = c.savedAt || new Date().toISOString(), meta = { ...c, videoFp: c.videoFp || videoFp };
      const rec = await recordCapture(game, c.id, seq, meta, buf, at, NOTE);
      for (const k of (await s.list({ prefix: `cap/${game}/${c.id}/crop-` })).blobs.map((b) => b.key)) {
        const region = k.split("crop-")[1].replace(/\.jpg$/, ""), cb = await s.get(k, { type: "arrayBuffer" });
        if (cb) await recordCrop(game, c.id, seq, meta, region, cb, at, NOTE);
      }
      const { id, ...rest } = c;
      await s.setJSON(`capmeta/${game}/${c.id}`, { ...rest, videoFp: meta.videoFp, exhibit: rec.exhibit, seq, file: rec.file, sha256: rec.sha256 });
      numbered++;
    } else {
      if (await s.get(`exref/${game}/skim-${it.n}`, { type: "json" })) continue;
      if (Date.now() - start > budgetMs) { remaining++; continue; }
      const buf = await s.get(`skim/${game}/s${pad(it.n)}.jpg`, { type: "arrayBuffer" });
      if (!buf) continue;
      await recordSkim(game, it.n, buf, skim, skim.savedAt || new Date().toISOString(), { videoFp });
      numbered++;
    }
  }
  if (!remaining) await s.setJSON(`evstate/${game}`, { upgradedAt: new Date().toISOString(), records: RECORDS_VERSION });
  return { done: !remaining, numbered, remaining };
}
// ---------- evidence tree: the one folder layout used by the page, the PC folder sync and Claude ----------
//   <GAME>/1_frames/      full frames (captures)        <GAME>/3_skim/   skim contact sheets
//   <GAME>/2_closeups/    region crops of those frames  <GAME>/4_hud/    HUD strips
//   <GAME>/bin/     items Terrell recycled (kept, restorable)
//   <GAME>/_retired       superseded / void numbers (listed, no file)
//   <GAME>/<GAME>_evidence_log.csv, README.txt
// One folder per capture type (2026-12-02). Folders are a view: the files, exhibit numbers, names and hashes never change,
// so moving a type to its own folder needs no renaming and no new custody entry. The type is also in every file name.
export const FOLDER_LIST = ["1_sweep", "2_change", "3_moments", "4_manual", "5_requests", "6_stitch", "7_closeups", "8_skim", "9_hud"];
const MOMENT_CATS = ["decision", "outcome", "threat", "opportunity", "check", "build", "capture", "sea"];
export function typeFolder(r) {
  if (r.kind === "crop") return "7_closeups";
  if (r.kind === "skim") return "8_skim";
  if (r.kind === "hud") return "9_hud";
  const reasons = String(r.reasons || ""), cat = r.category || "";
  if (/\bsweep\b/.test(reasons) || cat === "sweep") return "1_sweep";
  if (cat === "change") return "2_change";
  if (cat === "manual") return "4_manual";
  if (cat === "request") return "5_requests";
  if (cat === "stitch") return "6_stitch";
  if (MOMENT_CATS.includes(cat)) return "3_moments";
  return "3_moments";
}
export const FOLDERS = { capture: "1_sweep", crop: "7_closeups", skim: "8_skim", hud: "9_hud" };   // kept for older callers
export function buildTree(game, recs, plan) {
  const folderOf = (r) => (r.status === "recycled" ? "bin" : r.status === "superseded" || r.status === "void" ? "_retired" : typeFolder(r));
  const items = recs.map((r) => ({ path: `${game}/${folderOf(r)}/${r.file || r.exhibit + "_" + r.region}`, folder: folderOf(r), home: typeFolder(r), file: r.file || null,
    exhibit: r.exhibit, seq: r.seq, region: r.region, kind: r.kind, status: r.status, t: r.t ?? null, clock: r.clock || "", category: r.category || "",
    phase: r.phase || "", momentId: r.momentId || "", by: r.by || "", priority: r.priority ?? null, sha256: r.sha256 || "", bytes: r.bytes || 0,
    w: r.w || 0, h: r.h || 0, dtg: r.dtg || "", note: r.note || "", ref: r.ref || "" }));
  const order = [...FOLDER_LIST, "bin", "_retired", "other"];
  const folders = order.map((name) => ({ name, items: items.filter((i) => i.folder === name).map((i) => i.path) })).filter((f) => f.items.length);
  // links between items: crop -> its frame; a Build's before -> at -> after; decision -> outcome (plan pairs); redone -> replaced
  const links = [], byPath = Object.fromEntries(items.map((i) => [i.path, i]));
  const frameOf = Object.fromEntries(items.filter((i) => i.kind === "capture" && i.status !== "void").map((i) => [i.seq, i.path]));
  for (const i of items) if (i.kind === "crop" && frameOf[i.seq]) links.push({ type: "closeup-of", from: i.path, to: frameOf[i.seq] });
  const frames = items.filter((i) => i.kind === "capture" && i.momentId);
  const byMoment = {}; for (const f of frames) (byMoment[f.momentId] ||= []).push(f);
  for (const fs of Object.values(byMoment)) {
    const ph = (p) => fs.find((f) => (f.phase || "at") === p);
    const b = ph("before"), a = ph("at"), af = ph("after");
    if (b && af && !a && b.category === "stitch") { links.push({ type: "stitch", from: b.path, to: af.path }); continue; }   // resumed run: frame before the break -> frame at the join
    if (b && a) links.push({ type: "build-before", from: b.path, to: a.path });
    if (a && af) links.push({ type: "build-after", from: a.path, to: af.path });
  }
  for (const m of plan?.moments || []) {
    if (!m.pair || !byMoment[m.id] || !byMoment[m.pair]) continue;
    links.push({ type: "decision-outcome", from: (byMoment[m.id].find((f) => !f.phase || f.phase === "at") || byMoment[m.id][0]).path,
      to: (byMoment[m.pair].find((f) => !f.phase || f.phase === "at") || byMoment[m.pair][0]).path });
  }
  for (const i of items) { const m = /replaced by (\S+?) /.exec(i.note); if (m) { const to = items.find((x) => x.exhibit === m[1]); if (to) links.push({ type: "replaced-by", from: i.path, to: to.path }); } }
  const count = (st) => items.filter((i) => i.status === st).length;
  return { format: "evidence-tree/1", game, naming: "<GAME>_<exhibit>_t<video seconds>_<category>[-before|-after]_<region>.jpg",
    counts: { files: items.filter((i) => i.file).length, active: count("active"), recycled: count("recycled"), superseded: count("superseded"), void: count("void") },
    folders, items: byPath, links };
}

// ---------- extracted data: readings (numbers read off the screen) + tallies, one shape for the page and Claude ----------
//   readings/<game>  {rows:[{t, file?, troops, max, regen, gold, land, atWar, rank, note, by}]}  merged by (t to 0.1 s, by)
export const READING_FIELDS = ["troops", "max", "regen", "gold", "land", "atWar", "rank"];
export const getReadings = async (game) => (await getJSON(`readings/${game}`))?.rows || [];
export async function saveReadings(game, rows, by, replace = false) {
  const key = (r) => `${(Math.round((+r.t || 0) * 10) / 10).toFixed(1)}|${r.by}`;
  const cur = replace ? [] : await getReadings(game), map = new Map(cur.map((r) => [key(r), r]));
  for (const r0 of rows) { const r = { ...r0, t: Math.round((+r0.t || 0) * 10) / 10, by: r0.by || by, at: new Date().toISOString() }; map.set(key(r), { ...(map.get(key(r)) || {}), ...r }); }
  const out = [...map.values()].sort((a, b) => a.t - b.t);
  await store().setJSON(`readings/${game}`, { rows: out, savedAt: new Date().toISOString() });
  return out;
}
export function buildTally(game, caps, plan, readings, ann, lanes) {
  const live = caps.filter((c) => !c.recycled), count = (arr, f) => arr.reduce((o, x) => { const k = f(x); if (k != null && k !== "") o[k] = (o[k] || 0) + 1; return o; }, {});
  const ms = plan?.moments || [], ba = +(plan?.buildAfter ?? 30) || 30;
  const near = (t, tol = 1.5) => readings.reduce((best, r) => (Math.abs(r.t - t) <= tol && (!best || Math.abs(r.t - t) < Math.abs(best.t - t)) ? r : best), null);
  const pick = (r) => (r ? Object.fromEntries(READING_FIELDS.filter((k) => r[k] != null && r[k] !== "").map((k) => [k, r[k]])) : null);
  const diff = (a, b) => (a && b ? Object.fromEntries(READING_FIELDS.filter((k) => typeof a[k] === "number" && typeof b[k] === "number").map((k) => [k, +(b[k] - a[k]).toFixed(2)])) : null);
  const verdictAt = (t) => { const n = (ann?.notes || []).find((x) => (x.kind === "good" || x.kind === "bad") && Math.abs((x.t0 ?? 0) - t) <= 3); return n ? (n.kind === "good" ? "good" : "costly") : ""; };
  const builds = ms.filter((m) => m.category === "build").map((m) => { const b = pick(near(m.t - 2)), a = pick(near(m.t)), af = pick(near(m.t + ba));
    return { id: m.id, t: m.t, buildType: m.buildType || "", owner: m.owner === "neighbour" ? (m.ownerName || "neighbour") : "me", before: b, at: a, after: af, change: diff(b || a, af), verdict: verdictAt(m.t) }; });
  const byId = Object.fromEntries(ms.map((m) => [m.id, m]));
  const decisions = ms.filter((m) => m.category === "decision").map((m) => { const o = m.pair && byId[m.pair];
    return { id: m.id, t: m.t, reason: m.reason || "", at: pick(near(m.t)), outcome: o ? { id: o.id, t: o.t, reason: o.reason || "", at: pick(near(o.t)) } : null,
      change: o ? diff(pick(near(m.t)), pick(near(o.t))) : null, verdict: verdictAt(m.t) }; });
  const notes = ann?.notes || [];
  return { format: "game-data/1", game,
    shots: { kept: live.length, recycled: caps.length - live.length, byCategory: count(live, (c) => c.category || "sweep"), byPlacedBy: count(live, (c) => ({ you: "Terrell", claude: "Claude" })[c.by] || "auto") },
    moments: { total: ms.length, byCategory: count(ms, (m) => m.category), builds: { byType: count(ms.filter((m) => m.category === "build"), (m) => m.buildType || "other"),
        byOwner: count(ms.filter((m) => m.category === "build"), (m) => (m.owner === "neighbour" ? "neighbour" : "me")) },
      captures: count(ms.filter((m) => m.category === "capture"), (m) => `${m.direction || "?"} ${m.what || "?"}`), sea: count(ms.filter((m) => m.category === "sea"), (m) => m.seaKind || "other") },
    verdicts: { good: notes.filter((n) => n.kind === "good").length, costly: notes.filter((n) => n.kind === "bad").length },
    ...(lanes?.lanes?.length ? { lanes: lanes.lanes.map((l) => ({ id: l.id, name: l.name, trackable: l.trackable || null, moments: ms.filter((m) => m.lane === l.id).length,
      kept: ms.filter((m) => m.lane === l.id && (m.approved || m.locked || m.by === "you")).length, shots: live.filter((c) => c.momentId && byId[c.momentId]?.lane === l.id).length })) } : {}),
    buildAfter: ba, builds, decisions, readings };
}

// Game history: one line per game (page's Game history window and Claude's get_game_history read the same thing)
export async function gameHistory() {
  const out = [];
  for (const g of await listGames()) {
    const [caps, skim, plan, runs] = await Promise.all([listCaptures(g), getSkimIndex(g), getJSON(`plan/${g}`), listItems(g, "runs")]);
    const live = caps.filter((c) => !c.recycled), lastRun = runs[runs.length - 1] || null;
    out.push({ game: g, shots: live.length, binned: caps.length - live.length, moments: (plan?.moments || []).length,
      duration: +Math.max(skim?.duration || 0, ...caps.map((c) => +c.t || 0), 0).toFixed(1), skim: !!skim, cover: live[Math.floor(live.length / 3)]?.id || null,
      source: live.find((c) => c.source)?.source || "", lastActivity: caps.map((c) => c.savedAt || "").sort().pop() || "",
      lastRun: lastRun ? { run: lastRun.run, verdict: lastRun.verdict, complete: !!lastRun.complete, covered: lastRun.covered || null } : null });
  }
  return out.sort((a, b) => String(b.lastActivity).localeCompare(String(a.lastActivity)));
}

// Recycle bin: a screenshot is hidden, never erased. Its exhibit number stays retired with it, its custody records
// (full frame and crops) say "recycled" with who and when, and restore puts everything back to "active".
export async function setRecycled(game, id, on, by = "Terrell") {
  const s = store(), key = `capmeta/${game}/${id}`, meta = await s.get(key, { type: "json" });
  if (!meta) return null;
  const at = new Date().toISOString();
  const next = { ...meta }; if (on) next.recycled = { at, by }; else delete next.recycled;
  await s.setJSON(key, next);
  if (meta.seq) {
    const { blobs } = await s.list({ prefix: `custody/${game}/${pad(meta.seq)}_` });
    for (const b of blobs) {
      const r = await s.get(b.key, { type: "json" }); if (!r || r.status === "void" || r.status === "superseded") continue;
      const line = on ? `Recycled by ${by} ${dtg(at)}.` : `Restored by ${by} ${dtg(at)}.`;
      await s.setJSON(b.key, { ...r, status: on ? "recycled" : "active", note: `${r.note ? r.note + " " : ""}${line}` });
    }
  }
  return next;
}
export const isUpgraded = async (game) => !!(await getJSON(`evstate/${game}`));
