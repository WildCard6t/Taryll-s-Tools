# throw.tools: briefing for Claude
Owner: Terrell (GitHub WildCard6t). Australian. Thinks out loud, often by voice: find the point in rambling messages.

## What this is
throw.tools ("throw a tool at the problem"): a hub of tools organised by situation (folders), plus an "AI functions" category of functions Claude calls through an MCP connector.
Live: https://tarylltools.netlify.app. Netlify project: tarylltools, Free plan, 300 credits/month. Each production deploy costs 15 credits, so batch changes and test before pushing. Deploy previews are free.

## Bigger picture
Part of Terrell's "Executive Director" project: how a person operates effectively. Framework: Director (executive function) -> Mode x Suit, with triggers, practice and recall. Roworld (a Roblox territory-expansion game) is the test case. Tools should make attention and decisions visible and trainable.

## Repo layout
- public/index.html: hub. public/registry.json: shelf list (folders -> tools -> functions)
- public/ai-functions/directors-cut/index.html: Director's Cut (single page)
- netlify/functions/api.mjs: web API (header x-tools-key)
- netlify/functions/mcp.mjs: MCP server at /mcp/<TOOLS_KEY> (15 tools)
- netlify/lib/store.mjs: Netlify Blobs storage
- netlify/lib/evidence.mjs: record system (exhibit numbers, custody records, evidence log, one-time upgrade)
Secret TOOLS_KEY is a Netlify environment variable. Never commit it.

## Director's Cut, current state (v0.6, updated 2026-12-01)
- Video opens locally in the browser and is never uploaded. Screenshots go to Blobs per game folder (G01, G02...).
- Pipeline: brief -> skim (1 fps contact sheets) -> Claude places moments -> Terrell approves -> collect full shots + region crops -> Claude analyses -> annotation overlay.
- Baseline protocol v2: sweep every 10 s; change detection every 2 s (threshold 14, at least 3 s apart).
- Same video recognised by fingerprint (SHA-256 of size + first/last 2 MB). Saved-games dropdown, still viewer without the video, backup/import, resume.
- Overlays: Coach (where Terrell should look; GOOD/COSTLY rewards, Path B alternative routes, freeze-frames) and Under the hood (Claude's gaze, reads, conclusions with confidence and blind spots). Format attention-overlay/1.1, documented in save_annotations.
- Record system records/1 (v0.6): every capture, crop, skim sheet and HUD strip is filed as `<GAME>_<seq>_t<videotime>_<category>_<region>.jpg` with a chain-of-custody record (custody/<game>/<seq>_<region>). Exhibit numbers are claimed server-side with conditional writes (onlyIfNew), never reused; a lost race is kept as a "void" number. Redone skim sheets / HUD strips get a new number and the old record is marked superseded. Evidence log CSV via /api/evidence/<game>/csv and MCP get_evidence_log; get_exhibits views items by file name. HUD strip: HUD region every 1 s at native pixels, 30 s per strip image (box from the profile's "hud" region, else drawn by Terrell per game type). ZIP export in the Export tab (hand-rolled store-only ZIP, no library). Older items were numbered once in video-time order (evstate/<game> marks it done).

## Timeline visual language
Colour = why (sweep faint grey, change pale cyan, decision amber, outcome green, threat red, opportunity violet, check blue). Shape = who (thin line auto, bar Claude, ring Terrell). Height = priority 1-4. Arcs link decision -> outcome. Hatching = blind spot.

## Working rules
- How timestamps are chosen is being redesigned with Terrell. Don't change detection logic unless asked.
- Never lose saved work. Never create duplicates.
- Test in a browser before pushing. One push per batch of work.
- After each feature: plain-language report plus a feature score % (does it do exactly what was asked, what could improve, or good enough to move on).
- End every reply with Understanding % and Completion %.
- If a task would be better handled by a more dedicated role, say so.
- Mark guesses as guesses.
