# What Director's Cut captures (backup before the restyle)

Written 2026-12-02 by Claude, before restyling the UI to the "Transition Editor" look, so nothing is lost. The code is the source of truth; this is the checklist to compare against.

## Pictures and why they are taken (category → colour)
| Category | Colour | Who / how |
|---|---|---|
| sweep | #8b97a4 (faint grey) | auto, every N s (default 10) plus first and last frame |
| change | #9be8ff (pale cyan) | auto, whole-screen change ≥ threshold (default 14), checked every N s (default 2), at least gap s apart (default 3) |
| decision | #ffba30 amber | plan moment (Claude or Terrell) |
| outcome | #5ae678 green | plan moment, linked to a decision by `pair` |
| threat | #ff4848 red | plan moment |
| opportunity | #b07cff violet | plan moment |
| check (gauge) | #4f8dff blue | plan moment |
| build | #ff5fd2 magenta, letter C/P/F/O | B key or Claude; 3 shots: before (t-2 s), at, after-check (t+buildAfter, default 30 s); fields buildType, owner, ownerName, x, y |
| capture | #e8c547 gold | fields what, direction gained/lost, party |
| sea | #22b8a6 teal | field seaKind warship/landing/trade arrival/other (secondary) |
| request | #f5f7fa white | capture windows from Chat requests or Recipe windows |
| manual | #f5f7fa white | S key / Capture frame |
| stitch | #c9b8ff lavender | resumed run: frame before the break + frame at the join |
| skim | sheet | 1 fps, 30 frames per contact sheet |
| hud | strip | HUD region every 1 s, 30 s per strip image |

Shape = who (thin line auto, bar Claude, ring Terrell). Height = priority 1-4.

## File names (forensic)
`<GAME>_<seq>_t<videotime>_<category>[-before|-after]_<region>.jpg`, e.g. `G02_0042_t0123.4_decision_troops.jpg`. seq = exhibit number, never reused. region = full | crop region id | sheet | hud.

## Custody record (one per file)
exhibit, file, game, seq, region, kind (capture/crop/skim/hud), status (active/recycled/superseded/void), t, clock, category, reasons, by (auto/Claude/Terrell), priority, run, protocol (e.g. `v2 sweep=8`), dtg (Zulu), capturedAt, videoFp, source, sha256, w, h, bytes, ref, momentId, phase, parent, note, recordedAt.

## Folders (site tree, PC folder, ZIP)
One folder per capture type (since 2026-12-02): `<GAME>/1_sweep`, `2_change`, `3_moments` (decision, outcome, threat, opportunity, check, build, capture, sea), `4_manual` (Capture now, S key), `5_requests` (capture windows), `6_stitch`, `7_closeups` (region crops), `8_skim`, `9_hud`, `bin` (recycled), `_retired` (superseded/void). Folders are a view: exhibit numbers, names and hashes never change when the folder layout changes. Before 2026-12-02 the layout was `1_frames`, `2_closeups`, `3_skim`, `4_hud`; the PC folder sync moves copies out of those. Each game folder also holds `<GAME>_evidence_log.csv`, `evidence_tree.json`, `progress.json`, `README.txt`. Links: closeup-of, build-before, build-after, decision-outcome, replaced-by, stitch.

## Other records
- Plan (moments, brief, buildAfter, recipe {name, track, proto, windows, reads, regions, hud})
- Run reports (what each run tried, expected vs got)
- Readings (troops, max, regen, gold, land, atWar, rank at a video time) and the Data tab tally
- Stages / seasons (name, t, clock, exhibit, why, status proposed/approved)
- Recipes (named, reusable), Claude's proposals, HUD box, timeline picture

## Claude's connector tools
list_games, list_captures, get_captures, get_annotations, save_annotations, list_inbox, reply_request, get_skim, get_profile, save_profile, get_plan, save_plan, get_crops, get_evidence_log, get_exhibits, save_readings, get_game_data, get_all_games_data, get_game_history, get_recipes, propose_recipe, get_run_reports, propose_stages, get_stages, get_timeline_picture.
