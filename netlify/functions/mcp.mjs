// Claude's toolbox — the MCP server behind throw.tools.
// Connect at  https://<site>/mcp/<TOOLS_KEY>   (the key in the path is the password),
// or at /mcp with header  Authorization: Bearer <TOOLS_KEY>.
// Category: AI functions. Add new tools to TOOLS below; the hub lists them from /api-free/toolbox.json.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { GAME_RE, ID_RE, keyOk, listGames, listCaptures, getImage, getAnnotations, saveAnnotations,
  listItems, getItem, saveItem, getPlan, getProfile, getSkimIndex, putJSON, getBin, listKeys, savePlanMerged, getJSON, saveOrientation, getOrientation, getProfileProposal, saveTracking, getTracking, cleanReview, saveReviewDoc, getReview, proposeFound, getLanes, laneMapFor } from "../lib/store.mjs";
import { listEvidence, toCSV, getEvidenceFile, upgradeGame, isUpgraded, sha256, buildTree, buildTally, getReadings, saveReadings, gameHistory } from "../lib/evidence.mjs";

const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }] });
const game = z.string().regex(GAME_RE).describe("Game folder name, e.g. G02");
const b64 = (buf) => Buffer.from(buf).toString("base64");

function buildServer() {
  const server = new McpServer({ name: "throwtools", version: "0.1.0" });

  // ---------- Director's Cut (game footage review) ----------
  server.tool("list_games",
    "Director's Cut: list game folders that have screenshots or annotations. Read-only.",
    {}, async () => text({ games: await listGames() }));

  server.tool("list_captures",
    "Director's Cut: list a game's screenshots in time order — id, exhibit, forensic file name, video time t (seconds), clock (mm:ss.s), category (sweep / change / request / manual or a moment category incl. build, capture, sea), momentId, phase (before / at / after for a Build's three shots) and protocol version. Optional time window. Read-only.",
    { game, from: z.number().optional().describe("Start of window, video seconds"), to: z.number().optional().describe("End of window, video seconds"),
      reason: z.string().optional().describe("Only shots taken for this reason"),
      includeRecycled: z.boolean().optional().describe("Also list shots Terrell put in the recycle bin (hidden by default)") },
    async ({ game, from, to, reason, includeRecycled }) => {
      let caps = (await listCaptures(game)).filter((c) => includeRecycled || !c.recycled);
      if (from != null) caps = caps.filter((c) => c.t >= from);
      if (to != null) caps = caps.filter((c) => c.t <= to);
      if (reason) caps = caps.filter((c) => (c.reasons || []).includes(reason));
      return text({ game, count: caps.length, captures: caps.map(({ id, t, clock, reasons, category, by, priority, momentId, phase, protocol, w, h, diff, exhibit, file, recycled }) => ({ id, exhibit, file, t, clock, category, by, priority, momentId, phase: phase || undefined, reasons, protocol, w, h, diff, recycled: recycled || undefined })) });
    });

  server.tool("get_captures",
    "Director's Cut: view up to 6 screenshots at once. size 'medium' (1280px, default) is enough for most reading; use 'full' to read small HUD numbers. Read-only.",
    { game, ids: z.array(z.string().regex(ID_RE)).min(1).max(6).describe("Capture ids from list_captures"),
      size: z.enum(["medium", "full"]).optional() },
    async ({ game, ids, size }) => {
      const metas = Object.fromEntries((await listCaptures(game)).map((c) => [c.id, c]));
      const content = [];
      for (const id of ids) {
        const buf = await getImage(game, id, size === "full" ? "full" : "med");
        const m = metas[id];
        if (!buf) { content.push({ type: "text", text: `${id}: not found` }); continue; }
        content.push({ type: "text", text: `${m?.file || id} · video ${m?.clock ?? "?"} (t=${m?.t ?? "?"}s) · ${(m?.reasons || []).join("+")}` });
        content.push({ type: "image", data: b64(buf), mimeType: "image/jpeg" });
      }
      return { content };
    });

  server.tool("get_annotations",
    "Director's Cut: read the current overlay annotation file for a game (format attention-overlay/1). Read-only.",
    { game }, async ({ game }) => text((await getAnnotations(game)) || { none: true }));

  server.tool("save_annotations",
    "Director's Cut: REPLACE the overlay annotation file for a game. Format attention-overlay/1.1. " +
    "Top level: {format, version, samples:[t...], tracks:{claude:[{t,x,y,dwell,read}], you:[{t,x,y,dwell,label}]}, notes:[...], conclusions:[{t,dur,text,confidence 0-1,evidence:[[x,y]],caveat}]}. " +
    "x/y/box are 0..1 of the video frame; t/t0/t1 are VIDEO seconds. " +
    "Each note: {t0,t1, x,y | box:[x,y,w,h], priority 1-4, text (<=8 words on screen is ideal), read? (what Claude read there, shown in Under the hood), show? 'coach'|'hood', kind?}. " +
    "kind: 'plan' (banner, no position) | 'good' (reward a good decision; score:+N, pops +N and adds to the GOOD tally) | 'bad' (costly decision; score:N, adds to COSTLY tally) | 'missed' | 'warn' | " +
    "'path' (Path B: an alternative route; alt:{name:'Path B', steps:[...], outcome:'where it leads', confidence 0-1}; drawn violet and dashed). " +
    "Any note may carry path:[[x,y],...] (an arrow that draws itself on, telestrator style; width: line width, use it to encode army size like Minard), drawSec (draw-on seconds), dashed, " +
    "label_at:[x,y] (callout position), hold:N (freeze the video N seconds at t0 so a big point can be read; use for P1 lessons only). " +
    "Visual language: one job per mark, solid=seen / dashed=guess, at most 3 cues at once, only P1 pulses, colours mean the same as on the timeline. Read the existing file first and keep what should stay.",
    { game, annotations: z.record(z.any()).describe("The full annotation object") },
    async ({ game, annotations }) => {
      const s = JSON.stringify(annotations);
      if (s.length > 900000) return text("Too large — keep it under ~900 KB.");
      await saveAnnotations(game, annotations);
      return text({ ok: true, game, bytes: s.length });
    });

  server.tool("list_inbox",
    "Director's Cut: Terrell's notes (pinned to a spot and time on the video) and requests (things he wants tracked or looked at) for a game. Read-only.",
    { game }, async ({ game }) => text({ notes: await listItems(game, "notes"), requests: await listItems(game, "requests") }));

  server.tool("reply_request",
    "Director's Cut: answer one of Terrell's requests — set your reply, status (planned / done / declined) and optional capture windows [{from,to,every,why}] (video seconds) that his page can then capture.",
    { game, id: z.string().regex(ID_RE), reply: z.string().max(2000), status: z.enum(["planned", "done", "declined"]),
      rules: z.array(z.object({ from: z.number(), to: z.number(), every: z.number().min(0.5).max(10), why: z.string().max(120) })).max(6).optional() },
    async ({ game, id, reply, status, rules }) => {
      const cur = await getItem(game, "requests", id);
      if (!cur) return text("No such request.");
      await saveItem(game, "requests", id, { ...cur, reply, status, rules: rules ?? cur.rules ?? [], repliedAt: new Date().toISOString() });
      return text({ ok: true });
    });

  // ---------- v2 pipeline: skim -> profile -> plan -> collect -> crops ----------
  const CATS = ["decision", "outcome", "threat", "opportunity", "check", "build", "capture", "sea"];
  const CAT_DOC = "Categories: decision, outcome, threat, opportunity, check, plus " +
    "build (a building placed: buildType city|port|factory|other, owner me|neighbour, ownerName if known, x,y = where on screen 0..1; Collect also shoots 2 s before and an after-check buildAfter s later, default 30, to judge if it was a good choice: did max rise, gold recover, building survive), " +
    "capture (a building or ship gained or lost: what = building type or ship, direction gained|lost, party = from or to whom) and " +
    "sea (warships or troop landings near the coast, ships heading to a port: seaKind warship|landing|trade arrival|other). x,y are optional for every moment and place its Coach callout.";
  server.tool("get_skim",
    "Director's Cut stage 0: the skim of a game — one small frame per second packed into contact sheets (30 frames each, 6 across x 5 down, time printed on each cell), plus a per-second screen-change score. Call without sheets to get the index and the biggest change moments; then ask for up to 6 sheets. Read-only.",
    { game, sheets: z.array(z.number().int().min(0)).max(6).optional().describe("Sheet numbers to view (0-based)") },
    async ({ game, sheets }) => {
      const idx = await getSkimIndex(game);
      if (!idx) return text("No skim yet. Ask Terrell to press 'Run skim' in Director's Cut.");
      if (!sheets?.length) {
        const top = (idx.times || []).map((t, i) => ({ t, diff: idx.diffs?.[i] ?? 0 })).sort((a, b) => b.diff - a.diff).slice(0, 25).sort((a, b) => a.t - b.t);
        return text({ fps: idx.fps, perSheet: idx.perSheet, cols: idx.cols, sheets: idx.sheets, duration: idx.duration, biggestChanges: top });
      }
      const content = [];
      for (const n of sheets) {
        const buf = await getBin(`skim/${game}/s${String(n).padStart(4, "0")}.jpg`);
        const t0 = n * idx.perSheet / idx.fps;
        content.push({ type: "text", text: `sheet ${n}: video ${t0.toFixed(0)}s to ${(t0 + idx.perSheet / idx.fps).toFixed(0)}s, read left to right, top to bottom` });
        if (buf) content.push({ type: "image", data: b64(buf), mimeType: "image/jpeg" });
      }
      return { content };
    });

  server.tool("get_profile",
    "Director's Cut stage 2: a game TYPE's profile (e.g. roworld) — what the game is and where useful information sits on screen: regions [{id, label, box:[x,y,w,h] as 0..1, read}] plus notes on what counts as a significant moment. Read-only.",
    { type: z.string().regex(GAME_RE).describe("Game type, e.g. roworld") },
    async ({ type }) => text((await getProfile(type)) || { none: true }));

  server.tool("save_profile",
    "Director's Cut stage 2: create or REPLACE a game type's profile. Shape: {name, describe, regions:[{id (letters/digits/_-), label, box:[x,y,w,h] 0..1 of the frame, read: what to read there}], moments: [plain-language rules for significant moments], version}. Collect crops these regions from every planned capture.",
    { type: z.string().regex(GAME_RE), profile: z.record(z.any()) },
    async ({ type, profile }) => { await putJSON(`profile/${type}`, profile); return text({ ok: true, type }); });

  server.tool("get_plan",
    "Director's Cut stage 3: the moment plan for a game — Terrell's brief (goal and what to report), the game type, status (draft / approved / collected), blind spots, buildAfter (s) and moments [{id, t (video s), category, priority 1-4, reason, by: claude|you, locked, pair (id of linked decision/outcome), plus the category fields below}]. " + CAT_DOC + " Read-only.",
    { game }, async ({ game }) => text((await getPlan(game)) || { none: true, hint: "No plan yet. Read the brief from list_inbox or ask Terrell." }));

  server.tool("save_plan",
    "Director's Cut stage 3: write the moment plan (significant moments to capture in full quality). Moments Terrell LOCKED are kept even if you leave them out. Give every moment a stable id, a category (decision, outcome, threat, opportunity, check), priority 1-4 and a one-line reason; link each decision to its outcome with pair. Optional blind: [{from,to,why}] for stretches you could not judge. Leave status 'draft' so Terrell can approve before collection. " + CAT_DOC,
    { game,
      moments: z.array(z.object({ id: z.string().regex(ID_RE), t: z.number().min(0), category: z.enum(CATS), priority: z.number().int().min(1).max(4),
        reason: z.string().max(200), pair: z.string().optional(), locked: z.boolean().optional(),
        x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional(),
        buildType: z.enum(["city", "port", "factory", "other"]).optional(), owner: z.enum(["me", "neighbour"]).optional(), ownerName: z.string().max(60).optional(),
        what: z.string().max(40).optional(), direction: z.enum(["gained", "lost"]).optional(), party: z.string().max(60).optional(),
        seaKind: z.enum(["warship", "landing", "trade arrival", "other"]).optional() })).max(400),
      brief: z.string().max(4000).optional(), gameType: z.string().regex(GAME_RE).optional(),
      blind: z.array(z.object({ from: z.number(), to: z.number(), why: z.string().max(160) })).max(50).optional(),
      note: z.string().max(1000).optional() },
    async ({ game, moments, brief, gameType, blind, note }) => {
      const incoming = { moments: moments.map((m) => ({ ...m, by: "claude" })), status: "draft" };
      if (brief != null) incoming.brief = brief; if (gameType) incoming.gameType = gameType; if (blind) incoming.blind = blind; if (note != null) incoming.claudeNote = note;
      const plan = await savePlanMerged(game, incoming, "claude");
      return text({ ok: true, moments: plan.moments.length, keptLocked: plan.moments.filter((m) => m.locked && m.by !== "claude").length });
    });

  // ---------- Wave 0 Orient: understand the game before targeted capture ----------
  const TRACK_LANES = [...CATS, "reading", "stage", "other"];
  server.tool("save_orientation",
    "Director's Cut WAVE 0 (Orient): after reading the whole skim (get_skim) with Terrell's brief (get_plan) and the game type's profile (get_profile), save your orientation of THIS game: a short summary; the trackables (everything worth tracking: each with an id, name, where on screen (profile region id if one fits), purpose (why it matters), relatesTo (ids it drives or is driven by: the relationships under the hood), importance high|medium|low, the cue that shows it changing, kind number|event|state, and lane = the moment category it belongs to, or 'reading' for numbers read off the HUD); and ignore (things on screen that do not matter, with why). Replaces this game's previous orientation. If the shared profile lacks a screen region or a rule you needed, put it in profileAdditions: it is only PROPOSED, Terrell accepts or dismisses it; never call save_profile for this. Propose the game's stages separately with propose_stages. Take no pictures.",
    { game,
      summary: z.string().max(1500),
      trackables: z.array(z.object({ id: z.string().regex(ID_RE), name: z.string().max(60), region: z.string().max(40).optional(), where: z.string().max(120).optional(),
        purpose: z.string().max(240), relatesTo: z.array(z.string().regex(ID_RE)).max(8).optional(), importance: z.enum(["high", "medium", "low"]),
        cue: z.string().max(200).optional(), kind: z.enum(["number", "event", "state"]).optional(), lane: z.enum(TRACK_LANES).optional() })).min(1).max(40),
      ignore: z.array(z.object({ what: z.string().max(80), why: z.string().max(160) })).max(20).optional(),
      profileAdditions: z.object({ regions: z.array(z.object({ id: z.string().regex(ID_RE), label: z.string().max(60), box: z.array(z.number().min(0).max(1)).length(4), read: z.string().max(160) })).max(12).optional(),
        moments: z.array(z.string().max(240)).max(12).optional(), why: z.string().max(300).optional() }).optional() },
    async ({ game: g, summary, trackables, ignore, profileAdditions }) => {
      const r = await saveOrientation(g, { summary, trackables, ignore, profileAdditions }, "Claude");
      return text({ ok: true, trackables: r.trackables, profileAdditionsProposed: r.profileAdditionsProposed, note: r.profileAdditionsProposed ? `Terrell will accept or dismiss the ${r.gameType} profile additions.` : undefined });
    });
  server.tool("get_orientation",
    "Director's Cut: this game's wave-0 orientation (summary, trackables with purpose, relationships, importance and cues, things to ignore), plus any profile additions still waiting for Terrell. Use it to plan targeted captures and lane searches. Read-only.",
    { game }, async ({ game: g }) => { const o = await getOrientation(g); const type = o?.gameType || (await getPlan(g))?.gameType || "roworld";
      return text({ orientation: o, pendingProfileAdditions: await getProfileProposal(type), hint: o ? undefined : "No orientation yet: read the skim and call save_orientation." }); });

  server.tool("get_lanes", "Director's Cut: this game's custom Timeline lanes (rows Terrell accepted from what Claude found: id, name, what it tracks, the moment category its moments use). Pass a lane id as `lane` to propose_moments to fill one. Read-only.",
    { game }, async ({ game: g }) => text(await getLanes(g)));
  // ---------- Review: a deeper look at what the baseline caught ----------
  server.tool("save_review",
    "Director's Cut REVIEW (after wave 1, the baseline): look at what the baseline pictures caught (get_timeline_picture, get_exhibits, get_crops, get_orientation) and save: a short summary; findings (per thing to track: what you can see in the baseline, what is missing, confidence); readings (numbers you could read off the pictures at a video time: troops, max, regen, gold, land, rank, atWar, note; leave out anything you could not read, never guess; they go to Terrell's Data); and windows (capture windows for wave 2 where more pictures would pay: from, to (video seconds), every (seconds), why). Terrell sees windows as a card and may add them to his Recipe; nothing is captured by this tool.",
    { game, summary: z.string().max(1500).optional(),
      findings: z.array(z.object({ name: z.string().max(60), seen: z.string().max(300), gaps: z.string().max(240).optional(), confidence: z.enum(["high", "medium", "low"]).optional() })).max(30).optional(),
      windows: z.array(z.object({ from: z.number().min(0), to: z.number().min(0), every: z.number().min(0.5).max(600), why: z.string().max(160) })).max(12).optional(),
      readings: z.array(z.object({ t: z.number().min(0), troops: z.number().optional(), max: z.number().optional(), regen: z.number().optional(), gold: z.number().optional(), land: z.number().optional(), atWar: z.boolean().optional(), rank: z.number().int().optional(), note: z.string().max(200).optional() })).max(300).optional() },
    async ({ game: g, summary, findings, windows, readings }) => { const c = cleanReview({ summary, findings, windows, readings }, +(await getSkimIndex(g))?.duration || 0); await saveReviewDoc(g, c, "Claude");
      if (c.readings.length) await saveReadings(g, c.readings, "Claude"); return text({ ok: true, findings: c.findings.length, windows: c.windows.length, readings: c.readings.length }); });
  server.tool("get_review", "Director's Cut: the review of what this game's baseline caught (summary, findings, suggested capture windows). Read-only.", { game }, async ({ game: g }) => text({ review: await getReview(g) }));

  // ---------- Track: "tally this" ----------
  server.tool("propose_tracking",
    "Director's Cut TRACK: Terrell typed what he wants tallied (see get_tracking.request, or the prompt he pasted). Work out each thing to read (name, unit, where on screen, profile region id if one fits, the cue that shows it changing, kind number|event|state) and the video times to read it at (numbers: regularly and at moments of change, up to about 80 times in all; events: when each happens). Use get_orientation, get_skim and get_timeline_picture. Replaces only your earlier unapproved tracking proposals; everything else in the plan is kept. The times appear dashed on the Timeline for Terrell to keep or drop; readings are taken later, with Approve & collect. Take no pictures.",
    { game, request: z.string().max(600).optional().describe("Terrell's words, as given"),
      items: z.array(z.object({ id: z.string().regex(ID_RE), name: z.string().max(60), unit: z.string().max(20).optional(), kind: z.enum(["number", "event", "state"]).optional(),
        where: z.string().max(120).optional(), region: z.string().max(40).optional(), cue: z.string().max(200).optional() })).min(1).max(30),
      times: z.array(z.object({ t: z.number().min(0), items: z.array(z.string().regex(ID_RE)).max(30).optional(), why: z.string().max(160).optional() })).min(1).max(120) },
    async ({ game: g, request, items, times }) => text({ ok: true, ...(await saveTracking(g, { request, items, times }, "Claude")) }));
  server.tool("get_tracking", "Director's Cut: what Terrell asked to have tallied for this game (his words, the items and where they sit on screen). Read-only.",
    { game }, async ({ game: g }) => text({ tracking: await getTracking(g) }));

  // Lane search: Terrell presses "Find" on one Timeline lane; Claude looks for that kind of moment only
  server.tool("propose_moments",
    "Director's Cut lane search: propose moments of ONE category (e.g. build) after Terrell presses Find on that Timeline lane. Replaces only your earlier unapproved proposals of that category; every other moment in the plan is kept (unlike save_plan). They show dashed on that lane until Terrell keeps or drops each one; pictures are only taken when he presses Approve & collect. Only moments the footage shows: give the video time, a one-line reason (what you saw and where) and, for builds, buildType/owner/x,y. Find the moments with get_skim, get_timeline_picture and get_game_data. " + CAT_DOC,
    { game, category: z.enum(CATS),
      moments: z.array(z.object({ id: z.string().regex(ID_RE), t: z.number().min(0), priority: z.number().int().min(1).max(4).optional(), reason: z.string().max(200),
        x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional(),
        buildType: z.enum(["city", "port", "factory", "other"]).optional(), owner: z.enum(["me", "neighbour"]).optional(), ownerName: z.string().max(60).optional(),
        what: z.string().max(40).optional(), direction: z.enum(["gained", "lost"]).optional(), party: z.string().max(60).optional(),
        seaKind: z.enum(["warship", "landing", "trade arrival", "other"]).optional(), ref: z.string().max(40).optional(), pairWith: z.string().max(40).optional() })).max(200),
      note: z.string().max(600).optional(), lane: z.string().max(40).optional().describe("A custom lane id from get_lanes: the moments go on that lane (category should be the lane's own)") },
    async ({ game: g, category, moments, note, lane }) => {
      const r = await proposeFound(g, [category], { moments, note, lane }, "Claude");
      return text({ ok: true, category, ...r });
    });

  server.tool("get_crops",
    "Director's Cut stage 5: view close-up crops of profile regions (e.g. troop counter, leaderboard) for up to 8 captures — far easier to read small numbers than the full frame. Read-only.",
    { game, ids: z.array(z.string().regex(ID_RE)).min(1).max(8), regions: z.array(z.string()).max(6).optional().describe("Region ids; default all") },
    async ({ game, ids, regions }) => {
      const metas = Object.fromEntries((await listCaptures(game)).map((c) => [c.id, c]));
      const content = []; let total = 0;
      for (const id of ids) {
        const keys = (await listKeys(`cap/${game}/${id}/crop-`)).filter((k) => !regions?.length || regions.includes(k.split("crop-")[1].replace(/\.jpg$/, "")));
        const m = metas[id];
        content.push({ type: "text", text: `${id} · video ${m?.clock ?? "?"} · ${m?.category ?? ""}${keys.length ? "" : " · no crops (collect ran without a profile?)"}` });
        for (const k of keys) {
          if (total >= 24) break;
          const buf = await getBin(k); if (!buf) continue;
          content.push({ type: "text", text: "region " + k.split("crop-")[1].replace(/\.jpg$/, "") }, { type: "image", data: b64(buf), mimeType: "image/jpeg" }); total++;
        }
      }
      return { content };
    });

  // ---------- record system: evidence log ----------
  server.tool("get_evidence_log",
    "Director's Cut records: the evidence log for a game, one row per filed item in exhibit order (CSV). Every screenshot, crop, skim sheet and HUD strip has a forensic " +
    "file name <GAME>_<seq>_t<videotime>_<category>_<region>.jpg (seq = exhibit number, never reused; region full | crop region id | sheet | hud) and a chain-of-custody record: " +
    "video time, capture date-time group (Zulu), video fingerprint, source file, SHA-256 of the image bytes, why taken, placed by (auto / Claude / Terrell), priority, run, protocol, size. " +
    "status: active, recycled (Terrell put it in the recycle bin; leave it out of analysis), superseded (a redone skim sheet or HUD strip) or void (a retired number). ref is the capture id to use with get_captures / get_crops. " +
    "HUD strips stack one HUD crop per second (time printed on each row) for reading troops, max and +/s. Optional filters. Read-only.",
    { game, from: z.number().optional().describe("Start of window, video seconds"), to: z.number().optional().describe("End of window, video seconds"),
      kind: z.enum(["capture", "crop", "skim", "hud"]).optional(),
      format: z.enum(["csv", "json", "tree"]).optional().describe("csv (default), json, or tree: the folder layout Terrell sees in the Evidence room and on his PC (one folder per capture type: <GAME>/1_sweep, 2_change, 3_moments, 4_manual, 5_requests, 6_stitch, 7_closeups, 8_skim, 9_hud, plus bin and _retired) with links: closeup-of, build-before, build-after, decision-outcome, replaced-by, stitch (a resumed protocol run: the frame before the break and the frame where it carried on)") },
    async ({ game, from, to, kind, format }) => {
      let up = null;
      if (!(await isUpgraded(game))) up = await upgradeGame(game, 6000);
      let recs = await listEvidence(game);
      if (from != null) recs = recs.filter((r) => r.t == null || r.t >= from);
      if (to != null) recs = recs.filter((r) => r.t == null || r.t <= to);
      if (kind) recs = recs.filter((r) => r.kind === kind);
      const head = up && !up.done ? `NOTE: numbering older items, ${up.remaining} still to go. Call again for the full log.\n` : "";
      if (format === "tree") return text({ note: head || undefined, ...buildTree(game, recs, await getPlan(game)) });
      return text(format === "json" ? { note: head || undefined, count: recs.length, items: recs.map(({ key, records, ...r }) => r) } : head + toCSV(recs, await laneMapFor(game)));
    });

  server.tool("save_readings",
    "Director's Cut data: record numbers you read off the screen (HUD, leaderboard) at a video time, so they are tallied in Terrell's Data tab. " +
    "Each row: {t (video seconds), file? (forensic file name you read it from), troops, max, regen (+/s), gold, land (%), atWar (bool), rank, note}. Fields you couldn't read: leave out (never guess). " +
    "Rows merge by time (0.1 s) and author, so re-saving a time updates it. Read the HUD from get_crops or HUD strips (get_exhibits) for small numbers.",
    { game, rows: z.array(z.object({ t: z.number().min(0), file: z.string().max(120).optional(), troops: z.number().optional(), max: z.number().optional(), regen: z.number().optional(),
        gold: z.number().optional(), land: z.number().optional(), atWar: z.boolean().optional(), rank: z.number().int().optional(), note: z.string().max(200).optional() })).min(1).max(500),
      replace: z.boolean().optional().describe("true = replace all readings for this game") },
    async ({ game, rows, replace }) => { const out = await saveReadings(game, rows, "Claude", !!replace); return text({ ok: true, readings: out.length }); });

  server.tool("get_game_data",
    "Director's Cut data: the same tally Terrell sees in the Data tab. Shots kept/recycled by category and who placed them; moments by category, builds by type (city/port/factory/other) and owner, " +
    "captures gained/lost by what, sea activity by kind; good/costly verdict counts; each build's readings before (t-2 s), at and after the check (+buildAfter s) with the change; " +
    "each decision with its outcome and the change in readings; and all readings. Read-only.",
    { game }, async ({ game }) => {
      const [caps, plan, readings, ann] = await Promise.all([listCaptures(game), getPlan(game), getReadings(game), getAnnotations(game)]);
      return text(buildTally(game, caps, plan, readings, ann, await getLanes(game))); });

  server.tool("get_all_games_data",
    "Director's Cut data: the cross-game rollup (same as the Data tab's 'All games totals'): per game shots kept/recycled, moments, builds, readings, good/costly verdicts, and totals. Read-only.",
    {}, async () => { const rows = [];
      for (const g of await listGames()) { const [caps, plan, readings, ann] = await Promise.all([listCaptures(g), getPlan(g), getReadings(g), getAnnotations(g)]);
        const d = buildTally(g, caps, plan, readings, ann); rows.push({ game: g, shotsKept: d.shots.kept, shotsRecycled: d.shots.recycled, moments: d.moments.total,
          builds: d.moments.byCategory.build || 0, readings: d.readings.length, good: d.verdicts.good, costly: d.verdicts.costly }); }
      const total = rows.reduce((t, r) => { for (const k of Object.keys(r)) if (k !== "game") t[k] = (t[k] || 0) + r[k]; return t; }, {});
      return text({ format: "games-rollup/1", games: rows, total }); });

  server.tool("get_game_history",
    "Director's Cut: every game, newest activity first, as shown in Terrell's Game history window: shots kept and in the bin, moments, video length, " +
    "whether it has a skim, the source video file name, last activity, and the last run's verdict and how far it got. Start here to find a game. Read-only.",
    {}, async () => text({ games: await gameHistory() }));

  server.tool("propose_stages",
    "Director's Cut: propose the STAGES of a game (Terrell calls them seasons), each with the unique moment it is reached. Base them on evidence, never invent: " +
    "read get_skim sheets, the HUD clock ('TIME LEFT mm:ss / 40:00' in Roworld maps video time to game time), get_game_data readings and the timeline picture. " +
    "For Roworld typical stages are Opening (spawn and first expansion), Expansion/economy, Conflict (first sustained war or attacks), Late game/endgame (few players left, or elimination), " +
    "but use what the footage shows. Each stage: name, t (video seconds when it starts), clock (game clock then, if visible), exhibit (forensic file name or exhibit id that shows the moment), why (the evidence). " +
    "They appear as a dashed proposal on Terrell's Timeline until he approves. Replaces any earlier proposal.",
    { game, stages: z.array(z.object({ name: z.string().max(40), t: z.number().min(0), clock: z.string().max(12).optional(), exhibit: z.string().max(120).optional(),
        why: z.string().max(300), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() })).min(1).max(12), note: z.string().max(800).optional() },
    async ({ game: g, stages, note }) => { await putJSON(`stages/${g}`, { stages: stages.sort((a, b) => a.t - b.t).map((s) => ({ ...s, by: "Claude" })), status: "proposed", note: note || "", proposedAt: new Date().toISOString() });
      return text({ ok: true, stages: stages.length, hint: "Tell Terrell to open the Timeline and approve the stages." }); });

  server.tool("get_stages",
    "Director's Cut: a game's stages (seasons): name, start video time t, game clock, evidence exhibit, why, who set it, and status (proposed / approved / dismissed). Read-only.",
    { game }, async ({ game: g }) => text((await getJSON(`stages/${g}`)) || { none: true, hint: "No stages yet. Propose them with propose_stages." }));

  server.tool("get_timeline_picture",
    "Director's Cut: the game's evidence timeline as one picture, exactly as Terrell sees it in the Timeline window (header, game stages band, runs as coloured bars, bands of thumbnails " +
    "for sweep / change / moments / yours / stitch, skim sheets, red marks where a sweep is missing, orange stitch lines where a run resumed, legend). " +
    "It exists once Terrell presses 'Export picture' in the Timeline window; ask him to if it's missing or stale. Use it to grasp coverage at a glance, then get_exhibits for detail. Read-only.",
    { game }, async ({ game: g }) => { const buf = await getBin(`timelinepic/${g}.jpg`);
      if (!buf) return text("No timeline picture yet. Ask Terrell to open the Timeline window and press Export picture.");
      return { content: [{ type: "text", text: `${g} evidence timeline` }, { type: "image", data: b64(buf), mimeType: "image/jpeg" }] }; });

  server.tool("propose_recipe",
    "Director's Cut Studio: send Terrell a proposed capture recipe for a game. Read his 'track' list first (get_recipes with game), plus get_skim, get_profile and get_game_data. " +
    "You fill in the blanks: WHEN to shoot (windows: from/to/every in video seconds, with a why) and WHAT to read or crop (reads: fields to read like troops/max/regen/gold/land/atWar/rank or events; regions: profile region ids to crop). " +
    "Leave out what doesn't serve his list; for a simple game cover broadly, for a busy game be selective. Give an estimate (shots, MB at ~0.45 MB per full shot) and a short note on trade-offs. " +
    "It appears in his Recipe tab to review, apply, save and run; nothing runs until he presses Run. Optional proto changes {sweep,step,diff,gap} only if clearly better.",
    { game, windows: z.array(z.object({ from: z.number().min(0), to: z.number().min(0), every: z.number().min(0.5).max(60), why: z.string().max(160) })).max(60),
      reads: z.array(z.object({ field: z.string().max(40), how: z.string().max(160).optional() })).max(20).optional(),
      regions: z.array(z.string().max(40)).max(12).optional(),
      proto: z.object({ sweep: z.number().optional(), step: z.number().optional(), diff: z.number().optional(), gap: z.number().optional() }).optional(),
      estimate: z.object({ shots: z.number().optional(), mb: z.number().optional() }).optional(), note: z.string().max(1500).optional(),
      suggestions: z.array(z.object({ what: z.string().max(160), why: z.string().max(200).optional() })).max(12).optional()
        .describe("Things you noticed in the footage that aren't on his list but may matter (new numbers, events, UI elements). He can add each with one click.") },
    async ({ game: g, ...p }) => { await putJSON(`proposal/${g}`, { ...p, by: "Claude", at: new Date().toISOString() }); return text({ ok: true, windows: p.windows.length, hint: "Tell Terrell it's waiting in Studio > Recipe." }); });

  server.tool("get_recipes",
    "Director's Cut Studio: capture recipes. With game: the recipe saved with that game's plan (the parameters its data set was captured with). Without: Terrell's named, reusable recipes. " +
    "A recipe = {name, track (what Terrell wants tracked, in his words), proto:{sweep,step,diff,gap,q,maxW}, windows:[{from,to,every,why}] (extra shots, video seconds), hud (HUD strip after the run), buildAfter}. Read-only.",
    { game: game.optional() },
    async ({ game: g }) => g ? text({ game: g, recipe: (await getPlan(g))?.recipe || null })
      : text({ recipes: (await Promise.all((await listKeys("presets/")).map((k) => getJSON(k)))).filter(Boolean) }));

  server.tool("get_run_reports",
    "Director's Cut: the run reports for a game, newest first. After every baseline protocol run and every Approve & collect, the page writes a plain-language summary " +
    "of what it tried to capture: settings used, expected vs got (e.g. sweeps for the video length, planned moments and build before/after shots), what was skipped " +
    "(already saved, in the bin), how far it got, warnings, and a one-line verdict. Use it to check the capture did what Terrell expected before analysing. Read-only.",
    { game, limit: z.number().int().min(1).max(50).optional() },
    async ({ game, limit }) => text({ game, reports: (await listItems(game, "runs")).reverse().slice(0, limit || 10) }));

  server.tool("get_exhibits",
    "Director's Cut records: view up to 6 filed items by their forensic file names from get_evidence_log (any kind: full frames, crops, skim sheets, HUD strips). " +
    "Each comes with its custody line; the image's SHA-256 is checked against the record. Read-only.",
    { game, files: z.array(z.string().max(120)).min(1).max(6).describe("File names from get_evidence_log") },
    async ({ game, files }) => {
      const content = [];
      for (const f of files) {
        const got = await getEvidenceFile(game, f);
        if (!got) { content.push({ type: "text", text: `${f}: not found` }); continue; }
        const r = got.rec, ok = sha256(got.buf) === r.sha256;
        content.push({ type: "text", text: `${r.file} · ${r.exhibit} · video ${r.clock} · ${r.category} · by ${r.by} · ${r.dtg} · ${r.w}x${r.h} · ${r.status} · hash ${ok ? "verified" : "MISMATCH"}` });
        content.push({ type: "image", data: b64(got.buf), mimeType: "image/jpeg" });
      }
      return { content };
    });

  return server;
}

export default async (req, context) => {
  const pathKey = context?.params?.key;
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!keyOk(pathKey || bearer)) return new Response("Unauthorized", { status: 401 });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  const server = buildServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  console.info("mcp call", res.status);
  return res;
};

export const config = {
  path: ["/mcp", "/mcp/:key"],
  rateLimit: { windowSize: 60, windowLimit: 120, aggregateBy: ["ip", "domain"] },
};
