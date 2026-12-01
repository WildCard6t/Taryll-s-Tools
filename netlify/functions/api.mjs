// Web API used by the tool pages. Every call needs the header  x-tools-key: <TOOLS_KEY>.
import { GAME_RE, ID_RE, KINDS, keyOk, listGames, listCaptures, saveCapture, getImage,
  getAnnotations, saveAnnotations, listItems, saveItem, deleteItem } from "../lib/store.mjs";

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
          protocol: String(meta.protocol || ""), w: +meta.w || 0, h: +meta.h || 0, diff: meta.diff ?? null, source: String(meta.source || "").slice(0, 120) };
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
