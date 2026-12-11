# Hextrail SwiftBar widget

Menu bar plugin for [SwiftBar](https://github.com/swiftbar/SwiftBar) and xbar. Install steps for users are in the root [README](../../../README.md#menu-bar-widget-macos).

| File | Role |
| --- | --- |
| `hextrail.10s.sh` | Plugin entry. SwiftBar reads the refresh interval from the filename (`<name>.<interval>.sh`). It follows its own symlink, finds Node (PATH, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.volta/bin`, `~/.nvm/versions/node/*/bin`, needs Node 18+), and `exec`s the renderer. Apps started from the macOS GUI get a minimal PATH, which is why the lookup exists. With no Node it prints an "install Node" menu. `--copy` pipes the raw JSON into `pbcopy` (used by the "Copy JSON" menu item). |
| `hextrail-menu.mjs` | Zero-dependency renderer. Fetches `GET $HEXTRAIL_BASE_URL/api/widget?window=$HEXTRAIL_WINDOW` with a 1.5 s timeout and prints SwiftBar output. Always exits 0. Writes nothing to disk. `--copy` prints the raw response body instead of a menu. |

Behaviour:

- Title: `◆ $<costUsd> · <total tokens>`. At `budget.usedPct >= 90` it becomes `◆ $<spent today> / $<daily cap> ⚠`. `stale: true` adds a leading `⚠ `. Red (`color=#e5484d`) only at >= 90% budget or an error rate above 10% (`traces.errorRate` is a 0..1 fraction, so `> 0.10`).
- Unreachable server: `◆ offline` with a retry item. Bad JSON, a body without a numeric `costUsd`, 401, 400 and 5xx: `◆ error` with the reason. Missing optional fields (`budget`, `topModel`, `syncedAt`, token kinds) are left out or shown as zero.
- `|` and newlines in server strings are replaced so they cannot inject SwiftBar parameters.

## Testing without the real server

Serve fixtures from a throwaway mock outside the repo, then point the renderer at it:

```bash
cat > "$TMPDIR/hextrail-mock.mjs" <<'JS'
import http from "node:http";
const body = { generatedAt: "2026-12-11T10:00:00.000Z", window: "24h", costUsd: 1.4231, todayCostUsd: 0.8112,
  tokens: { input: 812000, output: 120000, cacheRead: 540000, cacheWrite: 30000 },
  traces: { total: 96, ok: 93, error: 2, running: 1, errorRate: 0.021 }, burnUsdPerHour: 0.0593,
  budget: { dailyUsd: 5, spentTodayUsd: 0.8112, remainingUsd: 4.1888, usedPct: 16.2 },
  topModel: { name: "claude-sonnet-4-5", costUsd: 0.8, sharePct: 56.2 },
  topProvider: { name: "claude-code", costUsd: 1.1, sharePct: 77.3 },
  syncedAt: "2026-12-11T09:59:40.000Z", stale: false };
http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}).listen(3999, "127.0.0.1");
JS
node "$TMPDIR/hextrail-mock.mjs" & MOCK=$!

# Minimal PATH, as when SwiftBar launches the plugin from the GUI.
env -i HOME="$HOME" PATH=/usr/bin:/bin HEXTRAIL_BASE_URL=http://127.0.0.1:3999 ./hextrail.10s.sh
HEXTRAIL_BASE_URL=http://127.0.0.1:1 ./hextrail.10s.sh    # offline menu
kill $MOCK
```

Edit the fixture to check the other states: `stale: true`, `budget.usedPct: 94`, `traces.errorRate: 15`, no `budget`, or a body that is not JSON.

Quick checks: `bash -n hextrail.10s.sh && node --check hextrail-menu.mjs`. In SwiftBar, "Refresh All" or `open -g "swiftbar://refreshallplugins"` reloads after an edit.
