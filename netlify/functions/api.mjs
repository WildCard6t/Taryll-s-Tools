// Web API used by the tool pages. Every call needs the header  x-tools-key: <TOOLS_KEY>.
import { GAME_RE, ID_RE, KINDS, keyOk, listGames, listCaptures, saveCapture, getImage,
  getAnnotations, saveAnnotations, listItems, saveItem, deleteItem,
  getPlan, getProfile, getSkimIndex, putJSON, putBin, getBin, savePlanMerged, getJSON } from "../lib/store.mjs";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (!keyOk(req.headers.get("x-tools-key"))) return bad("Wrong or missing key", 401);
  const [route, game, a, b] = parts;
  if (game && !GAME_RE.test(game)) return bad("Bad game name");
  const m = req.method;
  try {
    if (route === "ping") return json({ ok: true });
    if (route === "games" && m === "GET") return json({ games: await listGames() });

    if (route === "captures" && game) {
      if (m === "GET") return json({ captures: await listCaptures(game) });
      if (m === "POST") {
        const form = await req.formData();
        const meta = JSON.parse(form.get("meta") || "{}");
        const id = String(meta.id || "");
        if (!ID_RE.test(id)) return bad("Bad capture id");
        const full = form.get("full"), med = form.get("med");
        if (!(full instanceof Blob) || full.size === 0) return bad("Missing image");
        if (full.size > 5.5e6) return bad("Image too large", 413);
        const clean = { t: +meta.t || 0, clock: String(meta.clock || ""), reasons: Array.isArray(meta.reasons) ? meta.reasons.slice(0, 6).map(String) : [],
          protocol: String(meta.protocol || ""), w: +meta.w || 0, h: +meta.h || 0, diff: meta.diff ?? null, source: String(meta.source || "").slice(0, 120),
          category: String(meta.category || "sweep").slice(0, 20), by: String(meta.by || "auto").slice(0, 10), priority: +meta.priority || 3,
          momentId: meta.momentId ? String(meta.momentId).slice(0, 64) : null, run: meta.run ? String(meta.run).slice(0, 40) : null };
        await saveCapture(game, id, clean, full, med instanceof Blob && med.size ? med : null);
        return json({ ok: true, id });
      }
    }
    if (route === "image" && game && a && ID_RE.test(a)) {
      const buf = await getImage(game, a, b === "full" ? "full" : "med");
      if (!buf) return bad("Not found", 404);
      return new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" } });
    }
    if (route === "annotations" && game) {
      if (m === "GET") return json({ annotations: (await getAnnotations(game)) || null });
      if (m === "PUT") { const body = await req.json(); if (typeof body !== "object" || !body) return bad("Expected JSON object"); await saveAnnotations(game, body); return json({ ok: true }); }
    }
    if (route === "items" && game && KINDS.includes(a)) {
      if (m === "GET") return json({ items: await listItems(game, a) });
      if (m === "POST") {
        const body = await req.json();
        const id = newId();
        const item = { ...body, at: new Date().toISOString(), status: body.status || "new" };
        if (JSON.stringify(item).length > 20000) return bad("Too large");
        await saveItem(game, a, id, item);
        return json({ ok: true, id });
      }
      if (m === "DELETE" && b && ID_RE.test(b)) { await deleteItem(game, a, b); return json({ ok: true }); }
    }
    // ---- same-video recognition: fp/<fingerprint> -> game folder ----
    if (route === "fp" && game && /^[0-9a-f]{40}$/.test(game)) {
      if (m === "GET") return json({ match: (await getJSON(`fp/${game}`)) || null });
      if (m === "PUT") { const body = await req.json(); if (!GAME_RE.test(body?.game || "")) return bad("Bad game");
        const cur = (await getJSON(`fp/${game}`)) || { names: [] };
        const names = [...new Set([...(cur.names || []), String(body.name || "").slice(0, 160)])].filter(Boolean).slice(-20);
        await putJSON(`fp/${game}`, { game: cur.game || body.game, names, size: +body.size || 0, firstSeen: cur.firstSeen || new Date().toISOString() });
        return json({ ok: true, game: cur.game || body.game }); }
    }
    // ---- v2 ----
    if (route === "plan" && game) {
      if (m === "GET") return json({ plan: (await getPlan(game)) || null });
      if (m === "PUT") { const body = await req.json(); if (!body || !Array.isArray(body.moments)) return bad("Expected {moments:[...]}");
        if (body.moments.length > 2000) return bad("Too many moments"); await putJSON(`plan/${game}`, { ...body, lastEditBy: "you" }); return json({ ok: true }); }
    }
    if (route === "profile" && game) {   // here "game" is the game TYPE, e.g. roworld
      if (m === "GET") return json({ profile: (await getProfile(game)) || null });
      if (m === "PUT") { const body = await req.json(); if (!body || typeof body !== "object") return bad("Expected JSON"); await putJSON(`profile/${game}`, body); return json({ ok: true }); }
    }
    if (route === "skim" && game) {
      if (m === "GET") return json({ skim: (await getSkimIndex(game)) || null });
      if (m === "POST") {
        const form = await req.formData();
        const n = parseInt(form.get("n"), 10), img = form.get("sheet"), idx = form.get("index");
        if (!(n >= 0 && n < 2000) || !(img instanceof Blob)) return bad("Bad sheet");
        if (img.size > 5.5e6) return bad("Sheet too large", 413);
        await putBin(`skim/${game}/s${String(n).padStart(4, "0")}.jpg`, img);
        if (idx) await putJSON(`skim/${game}/index`, JSON.parse(idx));
        return json({ ok: true });
      }
    }
    if (route === "skimimg" && game && /^\d{1,4}$/.test(a || "")) {
      const buf = await getBin(`skim/${game}/s${a.padStart(4, "0")}.jpg`);
      return buf ? new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } }) : bad("Not found", 404);
    }
    if (route === "crops" && game && a && ID_RE.test(a) && m === "POST") {
      const form = await req.formData(); let n = 0;
      for (const [k, v] of form.entries()) { if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && v instanceof Blob && v.size < 2e6) { await putBin(`cap/${game}/${a}/crop-${k}.jpg`, v); n++; } }
      return json({ ok: true, saved: n });
    }
    return bad("Unknown route", 404);
  } catch (e) {
    console.error("api error", e);
    return bad("Server error: " + (e?.message || e), 500);
  }
};

export const config = {
  path: "/api/*",
  rateLimit: { windowSize: 60, windowLimit: 600, aggregateBy: ["ip", "domain"] },
};
