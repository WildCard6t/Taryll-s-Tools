// Web API used by the tool pages. Every call needs the header  x-tools-key: <TOOLS_KEY>.
import { GAME_RE, ID_RE, KINDS, keyOk, listGames, listCaptures, saveCapture, getImage,
  getAnnotations, saveAnnotations, listItems, saveItem, deleteItem,
  getPlan, getProfile, getSkimIndex, putJSON, putBin, getBin, savePlanMerged, getJSON, listKeys, saveOrientation, getOrientation, getProfileProposal, saveTracking, getTracking, cleanReview, saveReviewDoc, getReview, proposeFound, saveLanes, getLanes, laneMapFor } from "../lib/store.mjs";
import { assignExhibit, recordCapture, recordCrop, recordSkim, recordHud, listEvidence, toCSV, getEvidenceFile,
  upgradeGame, isUpgraded, getRecord, setRecycled, buildTree, buildTally, getReadings, saveReadings, gameHistory } from "../lib/evidence.mjs";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
// Capture time as sent by the page; fall back to the server's clock if missing or more than a day off.
const validIso = (s) => { const d = new Date(s); return !isNaN(d) && Math.abs(d - Date.now()) < 864e5 ? d.toISOString() : new Date().toISOString(); };

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (!keyOk(req.headers.get("x-tools-key"))) return bad("Wrong or missing key", 401);
  const [route, game, a, b] = parts;
  if (game && !GAME_RE.test(game)) return bad("Bad game name");
  const m = req.method;
  try {
    if (route === "ping") return json({ ok: true });
    if (route === "games" && m === "GET" && game === "summary") return json({ games: await gameHistory() });   // Game history: one line per game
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
          momentId: meta.momentId ? String(meta.momentId).slice(0, 64) : null, run: meta.run ? String(meta.run).slice(0, 40) : null,
          videoFp: /^[0-9a-f]{40}$/.test(meta.videoFp || "") ? meta.videoFp : "",
          phase: ["before", "at", "after"].includes(meta.phase) ? meta.phase : null };
        const capturedAt = validIso(meta.capturedAt);
        const existing = await getJSON(`capmeta/${game}/${id}`);
        if (existing) {   // never overwrite a saved capture (a retry after a lost reply lands here)
          return json({ ok: true, id, existed: true, exhibit: existing.exhibit || null, seq: existing.seq || null, file: existing.file || null });
        }
        if (!(await isUpgraded(game))) await upgradeGame(game, 3000);   // older items get the lower numbers
        const buf = await full.arrayBuffer();
        const seq = await assignExhibit(game, `cap-${id}`, "capture");
        const rec = await recordCapture(game, id, seq, clean, buf, capturedAt);
        await saveCapture(game, id, { ...clean, capturedAt, exhibit: rec.exhibit, seq, file: rec.file, sha256: rec.sha256 }, new Blob([buf]), med instanceof Blob && med.size ? med : null);
        return json({ ok: true, id, exhibit: rec.exhibit, seq, file: rec.file });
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
        const buf = await img.arrayBuffer(), index = idx ? JSON.parse(idx) : await getSkimIndex(game);
        if (!(await isUpgraded(game))) await upgradeGame(game, 3000);
        await putBin(`skim/${game}/s${String(n).padStart(4, "0")}.jpg`, new Blob([buf]));
        if (idx) await putJSON(`skim/${game}/index`, index);
        const rec = await recordSkim(game, n, buf, index, validIso(form.get("capturedAt")), { videoFp: /^[0-9a-f]{40}$/.test(form.get("videoFp") || "") ? form.get("videoFp") : "",
          source: String(form.get("source") || "").slice(0, 120) });
        return json({ ok: true, exhibit: rec.exhibit, file: rec.file });
      }
    }
    if (route === "skimimg" && game && /^\d{1,4}$/.test(a || "")) {
      const buf = await getBin(`skim/${game}/s${a.padStart(4, "0")}.jpg`);
      return buf ? new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } }) : bad("Not found", 404);
    }
    if (route === "crops" && game && a && ID_RE.test(a) && m === "POST") {
      const form = await req.formData(); let n = 0;
      const meta = await getJSON(`capmeta/${game}/${a}`), at = validIso(form.get("capturedAt")), files = [];
      for (const [k, v] of form.entries()) {
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(k) || !(v instanceof Blob) || v.size >= 2e6) continue;
        const buf = await v.arrayBuffer();
        if (meta?.seq && (await getRecord(game, meta.seq, k))) continue;   // already filed: never replace evidence
        await putBin(`cap/${game}/${a}/crop-${k}.jpg`, new Blob([buf])); n++;
        if (meta?.seq) files.push((await recordCrop(game, a, meta.seq, meta, k, buf, at)).file);
      }
      return json({ ok: true, saved: n, files });
    }
    // ---- recycle bin: POST /api/recycle/:game/:id  body {restore?:true} ----
    if (route === "recycle" && game && a && ID_RE.test(a) && m === "POST") {
      let body = {}; try { body = await req.json(); } catch {}
      const meta = await setRecycled(game, a, !body.restore);
      return meta ? json({ ok: true, recycled: !!meta.recycled }) : bad("Not found", 404);
    }
    // many at once (Recycle all / Restore all): POST /api/recyclemany/:game  body {ids:[...<=40], restore?:true}
    if (route === "recyclemany" && game && m === "POST") {
      const body = await req.json().catch(() => ({}));
      const ids = Array.isArray(body.ids) ? body.ids.filter((x) => ID_RE.test(String(x))).slice(0, 40) : [];
      let done = 0; for (const id of ids) if (await setRecycled(game, id, !body.restore)) done++;
      return json({ ok: true, done });
    }
    // ---- game stages ("seasons"): GET / PUT (approve or edit) / DELETE (dismiss) /api/stages/:game ----
    if (route === "stages" && game) {
      if (m === "GET") return json({ stages: (await getJSON(`stages/${game}`)) || null });
      if (m === "PUT") { const body = await req.json(); if (!Array.isArray(body?.stages) || body.stages.length > 30) return bad("Expected {stages:[...]}");
        const cur = (await getJSON(`stages/${game}`)) || {};
        await putJSON(`stages/${game}`, { ...cur, stages: body.stages, status: body.status === "approved" ? "approved" : cur.status || "proposed", approvedBy: body.status === "approved" ? "Terrell" : cur.approvedBy });
        return json({ ok: true }); }
      if (m === "DELETE") { await putJSON(`stages/${game}`, { stages: [], status: "dismissed" }); return json({ ok: true }); }
    }
    // ---- Claude's proposed recipe for a game (Studio): GET / DELETE /api/proposal/:game ----
    // ---- Wave 0 Orient: Claude's orientation of one game (what can be tracked, why, how it relates) ----
    if (route === "orient" && game) {
      if (m === "GET") return json({ orient: await getOrientation(game) });
      if (m === "PUT") { let body; try { body = await req.json(); } catch { return bad("Expected JSON"); }
        try { const r = await saveOrientation(game, body, "Claude (run from the page)", { run: body?.run && typeof body.run === "object" ? { model: String(body.run.model || "").slice(0, 40), inputTokens: +body.run.inputTokens || 0, outputTokens: +body.run.outputTokens || 0, costUsd: +body.run.costUsd || 0 } : undefined }); return json({ ok: true, ...r }); }
        catch (e) { return bad(String(e.message || e)); } }
      if (m === "DELETE") { await putJSON(`orient/${game}`, {}); return json({ ok: true }); }
    }
    // ---- Track: what Terrell wants tallied, what to read, and the times to read it at ----
    if (route === "tracks" && game) {
      if (m === "GET") return json({ tracks: await getTracking(game) });
      if (m === "PUT") { let body; try { body = await req.json(); } catch { return bad("Expected JSON"); }
        try { return json({ ok: true, ...(await saveTracking(game, body, "Claude (run from the page)")) }); } catch (e) { return bad(String(e.message || e)); } }
    }
    // ---- Custom lanes: extra Timeline rows for this game, made from what Claude found and accepted by Terrell ----
    if (route === "lanes" && game) {
      if (m === "GET") return json({ lanes: await getLanes(game) });
      if (m === "PUT") { let body; try { body = await req.json(); } catch { return bad("Expected JSON"); }
        try { return json({ ok: true, ...(await saveLanes(game, body)) }); } catch (e) { return bad(String(e.message || e)); } }
    }
    // ---- Find: moments of one lane's kind, proposed for keep or drop ----
    if (route === "found" && game && m === "PUT") { let body; try { body = await req.json(); } catch { return bad("Expected JSON"); }
      try { return json({ ok: true, ...(await proposeFound(game, body?.cats, body, "Claude (run from the page)")) }); } catch (e) { return bad(String(e.message || e)); } }
    // ---- Review: what the baseline caught (findings, readings, capture windows for wave 2) ----
    if (route === "review" && game) {
      if (m === "GET") return json({ review: await getReview(game) });
      if (m === "PUT") { let body; try { body = await req.json(); } catch { return bad("Expected JSON"); }
        try { const c = cleanReview(body, +(await getSkimIndex(game))?.duration || 0); await saveReviewDoc(game, c, "Claude (run from the page)", body.run);
          if (c.readings.length) await saveReadings(game, c.readings, "Claude (run from the page)");
          return json({ ok: true, findings: c.findings.length, windows: c.windows.length, readings: c.readings.length }); } catch (e) { return bad(String(e.message || e)); } }
    }
    // ---- additions Claude proposes to a game TYPE's shared profile (e.g. roworld): Terrell accepts or dismisses ----
    if (route === "profileprop" && game) {
      const type = game;
      if (m === "GET") return json({ proposal: await getProfileProposal(type) });
      if (m === "DELETE") { await putJSON(`profileprop/${type}`, {}); return json({ ok: true }); }
      if (m === "POST") { const prop = await getProfileProposal(type); if (!prop) return bad("Nothing to accept", 404);
        const cur = (await getProfile(type)) || { name: type, regions: [], moments: [] }, have = new Set((cur.regions || []).map((r) => r.id));
        const regions = [...(cur.regions || []), ...(prop.regions || []).filter((r) => r && r.id && !have.has(r.id))];
        const moments = [...(cur.moments || []), ...(prop.moments || []).filter((x) => !(cur.moments || []).includes(x))];
        await putJSON(`profile/${type}`, { ...cur, regions, moments, version: (+cur.version || 1) + 1, lastAcceptedAt: new Date().toISOString() });
        await putJSON(`profileprop/${type}`, null); return json({ ok: true, regions: regions.length, moments: moments.length }); }
    }
    if (route === "proposal" && game) {
      if (m === "GET") return json({ proposal: (await getJSON(`proposal/${game}`)) || null });
      if (m === "DELETE") { await putJSON(`proposal/${game}`, { dismissed: true }); return json({ ok: true }); }
    }
    // ---- the Timeline window drawn as one picture, for Claude: POST/GET /api/timelinepic/:game ----
    if (route === "timelinepic" && game) {
      if (m === "POST") { const form = await req.formData(), img = form.get("picture"); if (!(img instanceof Blob) || img.size > 5.5e6) return bad("Bad picture");
        await putBin(`timelinepic/${game}.jpg`, img); await putJSON(`timelinepic/${game}.meta`, { bytes: img.size }); return json({ ok: true }); }
      if (m === "GET") { const buf = await getBin(`timelinepic/${game}.jpg`); return buf ? new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } }) : bad("Not found", 404); }
    }
    // ---- named capture recipes (Studio): GET /api/presets, PUT /api/presets/:name ----
    if (route === "presets") {
      if (m === "GET" && !game) { const keys = await listKeys("presets/"); return json({ presets: (await Promise.all(keys.map((k) => getJSON(k)))).filter(Boolean) }); }
      if (m === "PUT" && game) { const body = await req.json(); if (!body || typeof body !== "object" || JSON.stringify(body).length > 20000) return bad("Bad recipe");
        await putJSON(`presets/${game}`, { ...body, name: game }); return json({ ok: true }); }
    }
    // ---- extracted data: tallies + readings for the Data tab (read-only here; Claude writes readings via MCP) ----
    if (route === "data" && game && m === "GET") {
      const [caps, plan, readings, ann] = await Promise.all([listCaptures(game), getPlan(game), getReadings(game), getAnnotations(game)]);
      return json({ data: buildTally(game, caps, plan, readings, ann, await getLanes(game)) });
    }
    // ---- record system ----
    if (route === "evidence" && game) {
      if (m === "POST" && a === "upgrade") return json(await upgradeGame(game, 7000));
      if (m === "GET" && a === "file" && b) {
        const f = await getEvidenceFile(game, b);
        return f ? new Response(f.buf, { headers: { "content-type": "image/jpeg", "x-sha256": f.rec.sha256, "cache-control": "private, max-age=86400" } }) : bad("Not found", 404);
      }
      if (m === "GET") {
        const recs = await listEvidence(game), upgraded = await isUpgraded(game);
        if (a === "tree") return json({ upgraded, tree: buildTree(game, recs, await getPlan(game)) });
        if (a === "csv") return new Response(toCSV(recs, await laneMapFor(game)), { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
          "content-disposition": `attachment; filename="${game}_evidence_log.csv"` } });
        return json({ upgraded, count: recs.length, items: recs });
      }
    }
    // HUD box drawn by Terrell, per game TYPE (used until the game's profile has a "hud" region)
    if (route === "hudbox" && game) {
      if (m === "GET") return json({ hudbox: (await getJSON(`hudbox/${game}`)) || null });
      if (m === "PUT") { const body = await req.json(); const bx = body?.box;
        if (!Array.isArray(bx) || bx.length !== 4 || bx.some((v) => !(v >= 0 && v <= 1)) || bx[2] < 0.005 || bx[3] < 0.005) return bad("Expected {box:[x,y,w,h]} as 0..1");
        await putJSON(`hudbox/${game}`, { box: bx.map((v) => +(+v).toFixed(5)), by: "Terrell" }); return json({ ok: true }); }
    }
    // HUD strip: one image per batch of per-second HUD crops, plus an index of which seconds are done
    if (route === "hud" && game) {
      if (m === "GET") return json({ hud: (await getJSON(`hud/${game}/index`)) || null });
      if (m === "POST") {
        const form = await req.formData();
        const n = parseInt(form.get("n"), 10), img = form.get("strip"), info = JSON.parse(form.get("info") || "{}");
        if (!(n >= 0 && n < 5000) || !(img instanceof Blob)) return bad("Bad strip");
        if (img.size > 5.5e6) return bad("Strip too large", 413);
        const buf = await img.arrayBuffer();
        await putBin(`hud/${game}/b${String(n).padStart(4, "0")}.jpg`, new Blob([buf]));
        const cur = (await getJSON(`hud/${game}/index`)) || { batches: {} };
        const meta = { t0: +info.t0 || 0, every: +info.every || 1, count: +info.count || 0, times: (info.times || []).slice(0, 120).map(Number), box: info.box,
          rowH: +info.rowH || 0, labelW: +info.labelW || 0 };
        const rec = await recordHud(game, n, buf, { ...meta, protocol: String(info.protocol || ""), source: String(info.source || "").slice(0, 120),
          videoFp: /^[0-9a-f]{40}$/.test(info.videoFp || "") ? info.videoFp : "", run: String(info.run || "").slice(0, 40) }, validIso(form.get("capturedAt")));
        cur.batches = { ...(cur.batches || {}), [n]: { ...meta, exhibit: rec.exhibit, file: rec.file } };
        await putJSON(`hud/${game}/index`, { perBatch: +info.perBatch || 30, every: meta.every, box: info.box, batches: cur.batches });
        return json({ ok: true, exhibit: rec.exhibit, file: rec.file });
      }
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
