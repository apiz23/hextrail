# hextrail

100% local-first AI agent, token, and skills monitor on SQLite.

## Quick start

```bash
npx hextrail
```

Or install globally:

```bash
npm install -g hextrail
hextrail
```

Requires **Node.js >= 22.5.0** (uses Node's built-in `node:sqlite`, zero native addons, zero Docker, zero cloud telemetry).

## Commands

### `hextrail` / `hextrail start`

Starts the local Hextrail dashboard and ingestion server on `http://127.0.0.1:3737`.

Options:

- `--port <n>` — Port to listen on (default: `3737`)
- `--host <addr>` — Host address to bind (default: `127.0.0.1`)
- `--db <path>` — SQLite database path (default: `~/.hextrail/hextrail.db`)
- `--password <pw>` — Enable optional self-hosted login lock (`HEXTRAIL_AUTH_MODE=required`)
- `--no-open` — Do not open the browser automatically
- `--no-sync` — Disable automatic startup session sync

### `hextrail stats [--db <path>] [--days <n>]`

Reads your local SQLite database directly in read-only mode and prints a terminal summary of traces, input/output/cache tokens, estimated USD cost, and breakdowns by AI provider and model.

### `hextrail skills`

Scans local AI provider skill directories (`~/.claude/skills`, `~/.codex/skills`, `~/.gemini/antigravity/skills`, `~/.gemini/skills`, `~/.agents/skills`, `~/.cursor/skills`, `~/.config/opencode/skills`, and the current workspace) and prints a table of detected providers, unique skills, drifted skills, and missing placements.

### `hextrail sync [--url <baseUrl>]`

Triggers `POST <baseUrl>/api/sync/local` (default: `http://127.0.0.1:3737`) on a running Hextrail server and prints imported/updated session counts per provider.

## License

MIT
