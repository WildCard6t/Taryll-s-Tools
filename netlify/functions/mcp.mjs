// Claude's toolbox — the MCP server behind throw.tools.
// Connect at  https://<site>/mcp/<TOOLS_KEY>   (the key in the path is the password),
// or at /mcp with header  Authorization: Bearer <TOOLS_KEY>.
// Category: AI functions. Add new tools to TOOLS below; the hub lists them from /api-free/toolbox.json.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { GAME_RE, ID_RE, keyOk, listGames, listCaptures, getImage, getAnnotations, saveAnnotations,
  listItems, getItem, saveItem, getPlan, getProfile, getSkimIndex, putJSON, getBin, listKeys, savePlanMerged } from "../lib/store.mjs";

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
    "Director's Cut: list a game's screenshots in time order — id, video time t (seconds), clock (mm:ss.s), why it was taken (sweep / change / request / manual) and protocol version. Optional time window. Read-only.",
    { game, from: z.number().optional().describe("Start of window, video seconds"), to: z.number().optional().describe("End of window, video seconds"),
      reason: z.string().optional().describe("Only shots taken for this reason") },
    async ({ game, from, to, reason }) => {
      let caps = await listCaptures(game);
      if (from != null) caps = caps.filter((c) => c.t >= from);
      if (to != null) caps = caps.filter((c) => c.t <= to);
      if (reason) caps = caps.filter((c) => (c.reasons || []).includes(reason));
      return text({ game, count: caps.length, captures: caps.map(({ id, t, clock, reasons, category, by, priority, momentId, protocol, w, h, diff }) => ({ id, t, clock, category, by, priority, momentId, reasons, protocol, w, h, diff })) });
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
        content.push({ type: "text", text: `${id} · video ${m?.clock ?? "?"} (t=${m?.t ?? "?"}s) · ${(m?.reasons || []).join("+")}` });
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
  const CATS = ["decision", "outcome", "threat", "opportunity", "check"];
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
    "Director's Cut stage 3: the moment plan for a game — Terrell's brief (goal and what to report), the game type, status (draft / approved / collected), blind spots and moments [{id, t (video s), category: decision|outcome|threat|opportunity|check, priority 1-4, reason, by: claude|you, locked, pair (id of linked decision/outcome)}]. Read-only.",
    { game }, async ({ game }) => text((await getPlan(game)) || { none: true, hint: "No plan yet. Read the brief from list_inbox or ask Terrell." }));

  server.tool("save_plan",
    "Director's Cut stage 3: write the moment plan (significant moments to capture in full quality). Moments Terrell LOCKED are kept even if you leave them out. Give every moment a stable id, a category (decision, outcome, threat, opportunity, check), priority 1-4 and a one-line reason; link each decision to its outcome with pair. Optional blind: [{from,to,why}] for stretches you could not judge. Leave status 'draft' so Terrell can approve before collection.",
    { game,
      moments: z.array(z.object({ id: z.string().regex(ID_RE), t: z.number().min(0), category: z.enum(CATS), priority: z.number().int().min(1).max(4),
        reason: z.string().max(200), pair: z.string().optional(), locked: z.boolean().optional() })).max(400),
      brief: z.string().max(4000).optional(), gameType: z.string().regex(GAME_RE).optional(),
      blind: z.array(z.object({ from: z.number(), to: z.number(), why: z.string().max(160) })).max(50).optional(),
      note: z.string().max(1000).optional() },
    async ({ game, moments, brief, gameType, blind, note }) => {
      const incoming = { moments: moments.map((m) => ({ ...m, by: "claude" })), status: "draft" };
      if (brief != null) incoming.brief = brief; if (gameType) incoming.gameType = gameType; if (blind) incoming.blind = blind; if (note != null) incoming.claudeNote = note;
      const plan = await savePlanMerged(game, incoming, "claude");
      return text({ ok: true, moments: plan.moments.length, keptLocked: plan.moments.filter((m) => m.locked && m.by !== "claude").length });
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
