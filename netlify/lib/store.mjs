// Storage layer for throw.tools — one site-wide Netlify Blobs store.
// Layout:
//   cap/<game>/<capId>/full.jpg   full-resolution screenshot
//   cap/<game>/<capId>/med.jpg    1280px copy (what Claude normally reads)
//   capmeta/<game>/<capId>        JSON: { t, clock, reasons, protocol, w, h, ... }
//   ann/<game>                    JSON: attention-overlay/1 annotation file
//   items/<game>/<kind>/<id>      JSON: notes and requests from Terrell
import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

const env = (k) => (globalThis.Netlify?.env?.get(k) ?? process.env[k]);

// In-memory fallback so the functions can be tested locally without Netlify.
const mem = new Map();
const memStore = {
  async get(k, o = {}) { if (!mem.has(k)) return null; const v = mem.get(k); return o.type === "json" ? JSON.parse(v) : o.type === "arrayBuffer" ? v : v; },
  async set(k, v, o = {}) { if (o.onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, v instanceof Blob ? await v.arrayBuffer() : v); return { modified: true }; },
  async setJSON(k, v, o = {}) { if (o.onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, JSON.stringify(v)); return { modified: true }; },
  async delete(k) { mem.delete(k); },
  async list({ prefix = "", directories = false } = {}) {
    const keys = [...mem.keys()].filter((k) => k.startsWith(prefix));
    if (!directories) return { blobs: keys.map((key) => ({ key })), directories: [] };
    const dirs = new Set(), blobs = [];
    for (const k of keys) { const rest = k.slice(prefix.length); const i = rest.indexOf("/"); if (i >= 0) dirs.add(prefix + rest.slice(0, i)); else blobs.push({ key: k }); }
    return { blobs, directories: [...dirs] };
  },
};

export const store = () => (env("TT_MEMORY") ? memStore : getStore({ name: "throwtools", consistency: "strong" }));

export const GAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const KINDS = ["notes", "requests", "runs"];   // runs = run reports (what each capture run tried to get, expected vs got)

export function keyOk(given) {
  const expected = env("TOOLS_KEY");
  if (!expected || !given) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- data helpers shared by the web API and the MCP server ----
export async function listGames() {
  const s = store();
  const [a, b] = await Promise.all([s.list({ prefix: "capmeta/", directories: true }), s.list({ prefix: "ann/" })]);
  const games = new Set(a.directories.map((d) => d.replace(/^capmeta\//, "").replace(/\/$/, "")));
  for (const x of b.blobs) games.add(x.key.replace(/^ann\//, ""));
  return [...games].sort();
}

export async function listCaptures(game) {
  const s = store();
  const { blobs } = await s.list({ prefix: `capmeta/${game}/` });
  const out = [];
  for (let i = 0; i < blobs.length; i += 25) {
    const part = await Promise.all(blobs.slice(i, i + 25).map((b) => s.get(b.key, { type: "json" })));
    part.forEach((m, k) => m && out.push({ id: blobs[i + k].key.split("/").pop(), ...m }));
  }
  return out.sort((x, y) => x.t - y.t);
}

export async function saveCapture(game, id, meta, full, med) {
  const s = store();
  await s.set(`cap/${game}/${id}/full.jpg`, full);
  if (med) await s.set(`cap/${game}/${id}/med.jpg`, med);
  await s.setJSON(`capmeta/${game}/${id}`, { ...meta, hasMed: !!med, savedAt: new Date().toISOString() });
}

export async function getImage(game, id, size = "med") {
  const s = store();
  let buf = await s.get(`cap/${game}/${id}/${size === "full" ? "full" : "med"}.jpg`, { type: "arrayBuffer" });
  if (!buf && size !== "full") buf = await s.get(`cap/${game}/${id}/full.jpg`, { type: "arrayBuffer" });
  return buf;
}

export const getAnnotations = (game) => store().get(`ann/${game}`, { type: "json" });
export const saveAnnotations = (game, ann) => store().setJSON(`ann/${game}`, { ...ann, savedAt: new Date().toISOString() });

export async function listItems(game, kind) {
  const s = store();
  const { blobs } = await s.list({ prefix: `items/${game}/${kind}/` });
  const all = await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })));
  return all.map((v, i) => v && { id: blobs[i].key.split("/").pop(), ...v }).filter(Boolean)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
export async function saveItem(game, kind, id, data) { await store().setJSON(`items/${game}/${kind}/${id}`, data); }
export async function getItem(game, kind, id) { return store().get(`items/${game}/${kind}/${id}`, { type: "json" }); }
export async function deleteItem(game, kind, id) { await store().delete(`items/${game}/${kind}/${id}`); }

// ---- v2: plan, game profile, skim, crops ----
export const getJSON = (key) => store().get(key, { type: "json" });
export const putJSON = (key, v) => store().setJSON(key, { ...v, savedAt: new Date().toISOString() });
export const getPlan = (game) => getJSON(`plan/${game}`);
export const getProfile = (type) => getJSON(`profile/${type}`);
export const getSkimIndex = (game) => getJSON(`skim/${game}/index`);
export async function putBin(key, blob) { await store().set(key, blob); }
export async function getBin(key) { return store().get(key, { type: "arrayBuffer" }); }
export async function listKeys(prefix) { return (await store().list({ prefix })).blobs.map((b) => b.key); }

// Merge a plan written by Claude with the current one: moments Terrell locked survive.
export async function savePlanMerged(game, incoming, by) {
  const cur = (await getPlan(game)) || { moments: [] };
  const locked = (cur.moments || []).filter((m) => m.locked);
  const ids = new Set((incoming.moments || []).map((m) => m.id));
  const moments = [...(incoming.moments || []), ...locked.filter((m) => !ids.has(m.id))].sort((a, b) => a.t - b.t);
  const plan = { ...cur, ...incoming, moments, lastEditBy: by };
  await putJSON(`plan/${game}`, plan);
  return plan;
}

// ---------- Wave 0 Orient: one validation + save path for the connector tool AND the page's "Run with Claude" ----------
export const TRACK_LANES = ["decision", "outcome", "threat", "opportunity", "check", "build", "capture", "sea", "reading", "stage", "other"];
const clip = (v, n) => String(v ?? "").slice(0, n);
const slug = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
export function cleanOrientation(b) {
  if (!b || typeof b !== "object") throw new Error("Expected an orientation object");
  const seen = new Set();
  const trackables = (Array.isArray(b.trackables) ? b.trackables : []).slice(0, 40).map((t, i) => {
    let id = slug(t?.id || t?.name) || "t" + (i + 1); while (seen.has(id)) id += "_"; seen.add(id);
    return { id, name: clip(t?.name || id, 60), region: t?.region ? clip(t.region, 40) : undefined, where: t?.where ? clip(t.where, 120) : undefined, purpose: clip(t?.purpose, 240),
      relatesTo: (Array.isArray(t?.relatesTo) ? t.relatesTo : []).map(slug).filter(Boolean).slice(0, 8), importance: ["high", "medium", "low"].includes(t?.importance) ? t.importance : "medium",
      cue: t?.cue ? clip(t.cue, 200) : undefined, kind: ["number", "event", "state"].includes(t?.kind) ? t.kind : undefined, lane: TRACK_LANES.includes(t?.lane) ? t.lane : undefined };
  }).filter((t) => t.name);
  if (!trackables.length) throw new Error("No trackables in the orientation");
  const known = new Set(trackables.map((t) => t.id)); for (const t of trackables) t.relatesTo = t.relatesTo.filter((r) => known.has(r) && r !== t.id);
  const ignore = (Array.isArray(b.ignore) ? b.ignore : []).slice(0, 20).map((x) => ({ what: clip(x?.what, 80), why: clip(x?.why, 160) })).filter((x) => x.what);
  let pa = null; const p = b.profileAdditions;
  if (p && typeof p === "object") {
    const regions = (Array.isArray(p.regions) ? p.regions : []).slice(0, 12).map((r) => ({ id: slug(r?.id || r?.label), label: clip(r?.label, 60), box: Array.isArray(r?.box) && r.box.length === 4 ? r.box.map((n) => Math.min(1, Math.max(0, +n || 0))) : null, read: clip(r?.read, 160) })).filter((r) => r.id && r.box);
    const moments = (Array.isArray(p.moments) ? p.moments : []).slice(0, 12).map((m) => clip(m, 240)).filter(Boolean);
    if (regions.length || moments.length) pa = { regions, moments, why: p.why ? clip(p.why, 300) : undefined };
  }
  return { summary: clip(b.summary, 1500), trackables, ignore, profileAdditions: pa };
}
export async function saveOrientation(game, body, by = "Claude", extra = {}) {
  const c = cleanOrientation(body), plan = await getPlan(game), type = plan?.gameType || "roworld";
  await putJSON(`orient/${game}`, { summary: c.summary, trackables: c.trackables, ignore: c.ignore, gameType: type, by, savedAt: new Date().toISOString(), ...extra });
  let proposed = 0;
  if (c.profileAdditions) { await putJSON(`profileprop/${type}`, { ...c.profileAdditions, fromGame: game, proposedAt: new Date().toISOString() }); proposed = c.profileAdditions.regions.length + c.profileAdditions.moments.length; }
  return { trackables: c.trackables.length, profileAdditionsProposed: proposed, gameType: type };
}
export async function getOrientation(game) { const o = await getJSON(`orient/${game}`); return o && Array.isArray(o.trackables) ? o : null; }
export async function getProfileProposal(type) { const p = await getJSON(`profileprop/${type}`); return p && (p.regions?.length || p.moments?.length) ? p : null; }

// ---------- Track: "tally this" -> what to read, where, and the moments to read it at (one path for the connector tool AND "Run with Claude") ----------
export async function saveTracking(game, body, by = "Claude") {
  if (!body || typeof body !== "object") throw new Error("Expected a tracking object");
  const seen = new Set();
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 30).map((t, i) => {
    let id = slug(t?.id || t?.name) || "t" + (i + 1); while (seen.has(id)) id += "_"; seen.add(id);
    return { id, name: clip(t?.name || id, 60), unit: t?.unit ? clip(t.unit, 20) : undefined, kind: ["number", "event", "state"].includes(t?.kind) ? t.kind : "number",
      where: t?.where ? clip(t.where, 120) : undefined, region: t?.region ? clip(t.region, 40) : undefined, cue: t?.cue ? clip(t.cue, 200) : undefined };
  }).filter((t) => t.name);
  if (!items.length) throw new Error("Nothing to track in the answer");
  const idx = await getSkimIndex(game), dur = +idx?.duration || 0, known = new Set(items.map((t) => t.id));
  const times = (Array.isArray(body.times) ? body.times : []).slice(0, 120).map((x) => ({ t: +x?.t, items: (Array.isArray(x?.items) ? x.items : []).map(slug).filter((i) => known.has(i)), why: clip(x?.why, 160) }))
    .filter((x) => Number.isFinite(x.t) && x.t >= 0 && (!dur || x.t <= dur + 1));
  if (!times.length) throw new Error("No usable times in the answer");
  const plan = (await getPlan(game)) || { moments: [], status: "draft" }, name = Object.fromEntries(items.map((t) => [t.id, t.name]));
  const keep = (plan.moments || []).filter((m) => !(m.track && m.by === "claude" && !m.locked && !m.approved));
  const stamp = Date.now().toString(36), used = new Set(keep.map((m) => m.id));
  const add = times.map((x, i) => ({ id: `tk_${stamp}_${i}`, t: +x.t.toFixed(2), category: "check", priority: 2, by: "claude", proposed: true, track: x.items,
    reason: clip(`Read ${(x.items.length ? x.items : [...known]).map((i) => name[i]).join(", ")}${x.why ? ": " + x.why : ""}`, 200) })).filter((m) => !used.has(m.id));
  await putJSON(`plan/${game}`, { ...plan, moments: [...keep, ...add].sort((a, b) => a.t - b.t), lastEditBy: by });
  await putJSON(`tracks/${game}`, { request: clip(body.request, 600), items, by, times: add.length, savedAt: new Date().toISOString(), run: body.run && typeof body.run === "object" ? { model: clip(body.run.model, 40), inputTokens: +body.run.inputTokens || 0, outputTokens: +body.run.outputTokens || 0, costUsd: +body.run.costUsd || 0 } : undefined });
  return { items: items.length, proposed: add.length };
}
export async function getTracking(game) { const t = await getJSON(`tracks/${game}`); return t && Array.isArray(t.items) ? t : null; }

// ---------- Review: a deeper look at what the baseline caught (findings, numbers read, capture windows for wave 2) ----------
const READ_KEYS = ["troops", "max", "regen", "gold", "land", "rank"];
export function cleanReview(b, dur = 0) {
  if (!b || typeof b !== "object") throw new Error("Expected a review object");
  const findings = (Array.isArray(b.findings) ? b.findings : []).slice(0, 30).map((f) => ({ name: clip(f?.name, 60), seen: clip(f?.seen, 300), gaps: f?.gaps ? clip(f.gaps, 240) : undefined, confidence: ["high", "medium", "low"].includes(f?.confidence) ? f.confidence : undefined })).filter((f) => f.name);
  const windows = (Array.isArray(b.windows) ? b.windows : []).slice(0, 12).map((w) => ({ from: Math.max(0, +w?.from || 0), to: +w?.to || 0, every: Math.min(600, Math.max(0.5, +w?.every || 0)), why: clip(w?.why, 160) }))
    .map((w) => (dur ? { ...w, to: Math.min(w.to, dur) } : w)).filter((w) => w.to > w.from && w.every > 0).map((w) => ({ ...w, from: +w.from.toFixed(1), to: +w.to.toFixed(1), every: +w.every.toFixed(1) }));
  const readings = (Array.isArray(b.readings) ? b.readings : []).slice(0, 300).map((r) => { const o = { t: +r?.t }; for (const k of READ_KEYS) if (Number.isFinite(+r?.[k]) && r[k] !== null && r[k] !== "") o[k] = +r[k]; if (typeof r?.atWar === "boolean") o.atWar = r.atWar; if (r?.note) o.note = clip(r.note, 200); return o; })
    .filter((r) => Number.isFinite(r.t) && r.t >= 0 && (!dur || r.t <= dur + 1) && Object.keys(r).some((k) => k !== "t" && k !== "note"));
  if (!findings.length && !windows.length && !readings.length && !b.summary) throw new Error("Nothing usable in the review");
  return { summary: clip(b.summary, 1500), findings, windows, readings };
}
export async function saveReviewDoc(game, c, by = "Claude", run) {
  await putJSON(`review/${game}`, { summary: c.summary, findings: c.findings, windows: c.windows, readingsCount: c.readings.length, by, savedAt: new Date().toISOString(),
    run: run && typeof run === "object" ? { model: clip(run.model, 40), inputTokens: +run.inputTokens || 0, outputTokens: +run.outputTokens || 0, costUsd: +run.costUsd || 0 } : undefined });
}
export async function getReview(game) { const r = await getJSON(`review/${game}`); return r && Array.isArray(r.findings) ? r : null; }

// ---------- Find: moments of one lane's kind, proposed for Terrell to keep or drop (connector tool AND "Run with Claude") ----------
export const FOUND_CATS = ["decision", "outcome", "threat", "opportunity", "check", "build", "capture", "sea"];
const nrm = (v) => Math.min(1, Math.max(0, +v));
export async function proposeFound(game, cats, body, by = "Claude") {
  const allowed = (Array.isArray(cats) ? cats : [cats]).filter((c) => FOUND_CATS.includes(c)); if (!allowed.length) throw new Error("Unknown lane");
  const list = Array.isArray(body?.moments) ? body.moments : []; if (!list.length) throw new Error("No moments in the answer");
  const idx = await getSkimIndex(game), dur = +idx?.duration || 0, plan = (await getPlan(game)) || { moments: [], status: "draft" };
  const laneDoc = body?.lane ? await getLanes(game) : null, laneId = laneDoc?.lanes?.some((l) => l.id === slug(body.lane)) ? slug(body.lane) : null;
  const keep = (plan.moments || []).filter((m) => !(laneId ? m.lane === laneId : allowed.includes(m.category) && !m.lane) || m.by !== "claude" || m.locked || m.approved || m.track);
  const used = new Set(keep.map((m) => m.id)), stamp = Date.now().toString(36), refs = {};
  const add = list.slice(0, 60).map((m, i) => {
    const t = +m?.t; if (!Number.isFinite(t) || t < 0 || (dur && t > dur + 1)) return null;
    const category = allowed.includes(m?.category) ? m.category : allowed.length === 1 ? allowed[0] : null; if (!category) return null;
    let id = ID_RE.test(m?.id || "") && !used.has(m.id) ? m.id : `fd_${stamp}_${i}`; used.add(id); if (m?.ref) refs[String(m.ref)] = id;
    const o = { id, t: +t.toFixed(2), category, priority: [1, 2, 3, 4].includes(+m?.priority) ? +m.priority : 2, reason: clip(m?.reason, 200), by: "claude", proposed: true, ...(laneId ? { lane: laneId } : {}), _pw: m?.pairWith ? String(m.pairWith) : null };
    if (Number.isFinite(+m?.x) && Number.isFinite(+m?.y) && m.x !== null && m.y !== null) { o.x = +nrm(m.x).toFixed(3); o.y = +nrm(m.y).toFixed(3); }
    if (["city", "port", "factory", "other"].includes(m?.buildType)) o.buildType = m.buildType;
    if (["me", "neighbour"].includes(m?.owner)) o.owner = m.owner;
    if (m?.ownerName) o.ownerName = clip(m.ownerName, 60); if (m?.what) o.what = clip(m.what, 40); if (m?.party) o.party = clip(m.party, 60);
    if (["gained", "lost"].includes(m?.direction)) o.direction = m.direction; if (["warship", "landing", "trade arrival", "other"].includes(m?.seaKind)) o.seaKind = m.seaKind;
    return o; }).filter(Boolean);
  if (!add.length) throw new Error("No usable moments in the answer");
  for (const o of add) { if (o._pw && refs[o._pw]) o.pair = refs[o._pw]; delete o._pw; }
  const search = { ...(plan.search || {}) }; for (const c of allowed) search[c] = { at: new Date().toISOString(), found: add.filter((m) => m.category === c).length, note: clip(body?.note, 300) };
  await putJSON(`plan/${game}`, { ...plan, moments: [...keep, ...add].sort((a, b) => a.t - b.t), lastEditBy: by, search });
  return { proposed: add.length, otherMomentsKept: keep.length };
}

// ---------- Custom lanes: per-game extra Timeline rows made from what Claude found (accepted by Terrell, one by one) ----------
export async function saveLanes(game, body) {
  if (!body || typeof body !== "object") throw new Error("Expected {lanes:[...]}");
  const seen = new Set(), lanes = (Array.isArray(body.lanes) ? body.lanes : []).slice(0, 30).map((l) => {
    let id = slug(l?.id || l?.name); if (!id) return null; while (seen.has(id)) id += "_"; seen.add(id);
    return { id, name: clip(l?.name || id, 40), sub: clip(l?.sub, 120), color: /^#[0-9a-f]{6}$/i.test(l?.color || "") ? l.color : "#9a9aa0", cat: FOUND_CATS.includes(l?.cat) ? l.cat : "check",
      trackable: l?.trackable ? slug(l.trackable) : undefined, kind: ["number", "event", "state"].includes(l?.kind) ? l.kind : undefined, cue: l?.cue ? clip(l.cue, 200) : undefined }; }).filter((l) => l && l.name);
  const dismissed = (Array.isArray(body.dismissed) ? body.dismissed : []).slice(0, 60).map(slug).filter(Boolean);
  await putJSON(`lanes/${game}`, { lanes, dismissed }); return { lanes: lanes.length };
}
export async function getLanes(game) { const l = await getJSON(`lanes/${game}`); return l && Array.isArray(l.lanes) ? l : { lanes: [], dismissed: [] }; }
// {momentId: custom lane name} for the CSV, or null when the game has no custom lanes
export async function laneMapFor(game) { const l = await getLanes(game); if (!l.lanes.length) return null; const name = Object.fromEntries(l.lanes.map((x) => [x.id, x.name])), plan = await getPlan(game), out = {};
  for (const m of plan?.moments || []) if (m.lane && name[m.lane]) out[m.id] = name[m.lane]; return out; }
