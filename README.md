# throw.tools

A one-stop shop of tools built for real problems, plus the functions Claude uses.

- `public/` — the site. `registry.json` is the shelf list: add a folder, tool or function there and the hub shows it.
- `public/ai-functions/directors-cut/` — Director's Cut: open a game video locally, capture screenshots by protocol v1, overlay preview.
- `netlify/functions/api.mjs` — web API for tool pages (header `x-tools-key`).
- `netlify/functions/mcp.mjs` — Claude's toolbox (MCP server) at `/mcp/<TOOLS_KEY>`.
- `netlify/lib/store.mjs` — storage in Netlify Blobs.

Secret: set `TOOLS_KEY` as a secret environment variable in Netlify. Never commit it.

## Adding a function for Claude
1. Add a `server.tool(...)` in `netlify/functions/mcp.mjs`.
2. Add a `{ "type": "function", ... }` entry in `public/registry.json` under the right folder.
3. Test on a deploy preview (free), then merge to `main` (one production deploy).
