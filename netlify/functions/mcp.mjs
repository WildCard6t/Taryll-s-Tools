// Claude's toolbox — the MCP server behind throw.tools.
// Connect at  https://<site>/mcp/<TOOLS_KEY>   (the key in the path is the password),
// or at /mcp with header  Authorization: Bearer <TOOLS_KEY>.
// Category: AI functions. Add new tools to TOOLS below; the hub lists them from /api-free/toolbox.json.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { GAME_RE, ID_RE, keyOk, listGames, listCaptures, getImage, getAnnotations, saveAnnotations,
  listItems, getItem, saveItem } from "../lib/store.mjs";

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
      return text({ game, count: caps.length, captures: caps.map(({ id, t, clock, reasons, protocol, w, h, diff }) => ({ id, t, clock, reasons, protocol, w, h, diff })) });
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
    "Director's Cut: REPLACE the overlay annotation file for a game. Format attention-overlay/1: {format, version, samples:[t...], tracks:{claude:[{t,x,y,dwell,read}], you:[{t,x,y,dwell,label}]}, notes:[{t0,t1,x,y|box:[x,y,w,h],priority:1-4,kind?,text,read?,show?}], conclusions:[{t,dur,text,confidence,evidence:[[x,y]],caveat}]}. x/y are 0..1 of the frame. Read the existing file first and keep what should stay.",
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
