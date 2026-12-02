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
