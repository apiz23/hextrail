# Hextrail SwiftBar widget

Menu bar plugin for [SwiftBar](https://github.com/swiftbar/SwiftBar) and xbar (macOS). Install steps for users are in the root [README](../../../README.md#menu-bar-widget-macos).

| File | Role |
| --- | --- |
| `hextrail.10s.sh` | Plugin entry. SwiftBar reads the refresh interval from the filename (`<name>.<interval>.sh`). It follows its own symlink, finds Node (PATH, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.volta/bin`, `~/.nvm/versions/node/*/bin`, needs Node 18+), and `exec`s the renderer. Apps started from the macOS GUI get a minimal PATH, which is why the lookup exists. With no Node it prints an "install Node" menu. `--copy` pipes the raw JSON into `pbcopy` (used by the "Copy JSON" menu item). |
| `hextrail-menu.mjs` | Zero-dependency renderer. Fetches `GET $HEXTRAIL_BASE_URL/api/widget?window=$HEXTRAIL_WINDOW` with a 1.5 s timeout and prints SwiftBar output. Always exits 0. Writes nothing to disk. `--copy` prints the raw response body instead of a menu. |

## Behaviour

- **Menu bar title:** `◆ $<costUsd> · <4-bar mini sparkline>` (falls back to compact total tokens when `series` is absent). At `budget.usedPct >= 90` it becomes `◆ $<spent today> / $<daily cap> ⚠`. `stale: true` adds a leading `⚠ `. Red (`color=#e5484d`) triggers at >= 90% budget or an error rate above 10% (`traces.errorRate` is a 0..1 fraction, so `> 0.10`).
- **Top-level dropdown (important metrics & charts only):**
  - **Spend & Comparison header:** Window spend paired with period-over-period delta (`▲ +X%` / `▼ -X% vs prev`), tinted green (`#22c55e`) when spend is down and red (`#e5484d`) when up >25% or error rate >10%.
  - **Spend Trend Sparkline:** 8-bucket Unicode sparkline (`▁▂▃▄▅▆▇█`) + hourly burn rate, with a hover submenu showing a bucket-by-bucket mini bar chart.
  - **Daily Budget Bar:** 10-block progress bar (`███░░░░░░░`) + percentage (red at >= 90%).
  - **Provider & Model Comparison Bar Charts:** Inline Menlo-aligned 10-block bar charts for the top 3 providers and top 3 models by cost.
  - **Cache Efficiency Bar:** 10-block cache hit ratio bar + compact total token volume (when tokens > 0).
  - **Primary action:** `Open Dashboard`.
- **`⋯ More` submenu:** Tucks all secondary diagnostics and actions out of the main view:
  - `Token Breakdown` (Input, Output, Cache read, Cache write, Total)
  - `Trace Health` (ok / error / running counts and error rate)
  - `Period Comparison` (Cost, Traces, Tokens vs previous equal-length window)
  - `Sync Status` (last synced age or stale warning)
  - `Copy JSON` and `Refresh`
- **Resilience:** Unreachable server renders `◆ offline` with a retry item. Bad JSON, a body without a numeric `costUsd`, 401, 400, and 5xx render `◆ error` with the reason. Missing optional fields (`budget`, `comparison`, `series`, `providers`, `models`, `cacheHitPct`, `topModel`, `syncedAt`) degrade gracefully. `|` and newlines in server strings are replaced so they cannot inject SwiftBar parameters.

## Testing without the real server

Serve fixtures from a throwaway mock outside the repo, then point the renderer at it:

```bash
cat > "$TMPDIR/hextrail-mock.mjs" <<'JS'
import http from "node:http";
const body = {
  generatedAt: "2026-12-11T10:00:00.000Z",
  window: "24h",
  costUsd: 12.40,
  todayCostUsd: 6.20,
  tokens: { input: 812000, output: 120000, cacheRead: 540000, cacheWrite: 30000 },
  cacheHitPct: 66.5,
  traces: { total: 96, ok: 93, error: 2, running: 1, errorRate: 0.021 },
  burnUsdPerHour: 0.5167,
  budget: { dailyUsd: 20, spentTodayUsd: 6.20, remainingUsd: 13.80, usedPct: 31 },
  topModel: { name: "claude-opus-4-5", costUsd: 9.80, sharePct: 79.0 },
  topProvider: { name: "claude", costUsd: 10.90, sharePct: 87.9 },
  comparison: {
    prevCostUsd: 15.10, costDeltaPct: -17.9,
    prevTraces: 110, tracesDeltaPct: -12.7,
    prevTokens: 1750000, tokensDeltaPct: -14.2,
  },
  series: [
    { label: "2026-12-10T10:00:00.000Z", costUsd: 0.40, traces: 4, tokens: 60000 },
    { label: "2026-12-10T13:00:00.000Z", costUsd: 1.10, traces: 9, tokens: 140000 },
    { label: "2026-12-10T16:00:00.000Z", costUsd: 2.30, traces: 18, tokens: 290000 },
    { label: "2026-12-10T19:00:00.000Z", costUsd: 0.90, traces: 8, tokens: 110000 },
    { label: "2026-12-10T22:00:00.000Z", costUsd: 1.80, traces: 14, tokens: 210000 },
    { label: "2026-12-11T01:00:00.000Z", costUsd: 0.60, traces: 5, tokens: 80000 },
    { label: "2026-12-11T04:00:00.000Z", costUsd: 2.10, traces: 16, tokens: 260000 },
    { label: "2026-12-11T07:00:00.000Z", costUsd: 3.20, traces: 22, tokens: 352000 },
  ],
  providers: [
    { name: "claude", costUsd: 10.90, tokens: 1320000, sharePct: 87.9 },
    { name: "codex", costUsd: 1.50, tokens: 182000, sharePct: 12.1 },
  ],
  models: [
    { name: "claude-opus-4-5", costUsd: 9.80, tokens: 950000, sharePct: 79.0 },
    { name: "claude-sonnet-4-5", costUsd: 1.10, tokens: 370000, sharePct: 8.9 },
    { name: "o3-mini", costUsd: 1.50, tokens: 182000, sharePct: 12.1 },
  ],
  syncedAt: "2026-12-11T09:59:40.000Z",
  stale: false,
};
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

Edit the fixture to check the other states: `stale: true`, `budget.usedPct: 94`, `traces.errorRate: 0.15`, no `budget`, legacy payload without `series`/`comparison`/`providers`/`models`, or a body that is not JSON.

Quick checks: `bash -n hextrail.10s.sh && node --check hextrail-menu.mjs`. In SwiftBar, "Refresh All" or `open -g "swiftbar://refreshallplugins"` reloads after an edit.
