#!/usr/bin/env node
// Hextrail menu bar renderer for SwiftBar / xbar. Zero dependencies.
//
// Reads GET <HEXTRAIL_BASE_URL>/api/widget?window=<HEXTRAIL_WINDOW> and prints
// SwiftBar plugin output: the first line is the menu bar title, the lines after
// `---` are the dropdown. It always exits 0 and never prints anything else, so
// an unreachable or misbehaving server shows up as a menu, not a plugin error.
//
//   node hextrail-menu.mjs          render the menu
//   node hextrail-menu.mjs --copy   print the raw widget JSON (for pbcopy)

const BASE_URL = (process.env.HEXTRAIL_BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const WINDOW = process.env.HEXTRAIL_WINDOW || "24h";
const PLUGIN_PATH = process.env.HEXTRAIL_PLUGIN_PATH || "";
const SHOW_BUDGET = process.env.HEXTRAIL_SHOW_BUDGET === "1";
const TIMEOUT_MS = 1500;
const ALERT_COLOR = "#e5484d";
const GOOD_COLOR = "#22c55e";
const MUTED_COLOR = "#8e8e93";
const MONO = "font=Menlo size=12";
const SECTION_STYLE = `size=11 color=${MUTED_COLOR}`;
const TITLE_MAX = 40;
const SPARK_CHARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const widgetUrl = `${BASE_URL}/api/widget?window=${encodeURIComponent(WINDOW)}`;

async function fetchWidget() {
  let res;
  try {
    res = await fetch(widgetUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { kind: "offline" };
  }
  let text = "";
  try {
    text = await res.text();
  } catch {
    return { kind: "offline" };
  }
  if (res.status === 401) return { kind: "error", text, reason: "Server requires login (401)" };
  if (res.status === 400) return { kind: "error", text, reason: `Server rejected window "${WINDOW}" (400)` };
  if (!res.ok) return { kind: "error", text, reason: `Server error (HTTP ${res.status})` };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { kind: "error", text, reason: "Unreadable response" };
  }
  if (!data || typeof data !== "object" || !isNum(data.costUsd)) {
    return { kind: "error", text, reason: "Unreadable response" };
  }
  return { kind: "ok", text, data };
}

// ---------- formatting ----------

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function num(v, fallback = 0) {
  return isNum(v) ? v : fallback;
}

// SwiftBar treats `|` as the start of parameters and a newline as a new item.
function clean(s) {
  return String(s ?? "").replace(/[\r\n]+/g, " ").replace(/\|/g, "¦").trim();
}

function usd(v, dp = 2) {
  return `$${num(v).toFixed(dp)}`;
}

// $5 rather than $5.00 for round budget caps.
function usdShort(v) {
  const n = num(v);
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

function compact(n) {
  n = Math.max(0, num(n));
  const fmt = (v, unit) => {
    const s = v >= 10 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, "");
    return s + unit;
  };
  if (n >= 1e9) return fmt(n / 1e9, "B");
  if (n >= 1e6) return fmt(n / 1e6, "M");
  if (n >= 1e3) return fmt(n / 1e3, "k");
  return Math.round(n).toString();
}

function pct(v) {
  return `${Math.round(num(v))}%`;
}

function bar(usedPct, width = 10, minNonZero = false) {
  const p = num(usedPct);
  if (minNonZero) {
    if (p <= 0) return "░".repeat(width);
    if (p >= 100) return "█".repeat(width);
    const filled = Math.max(1, Math.min(width - 1, Math.round((p / 100) * width)));
    return "█".repeat(filled) + "░".repeat(width - filled);
  }
  const filled = Math.max(0, Math.min(width, Math.round((p / 100) * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function sparkline(values) {
  if (!values.length) return "";
  const max = Math.max(...values, 0);
  if (max <= 0) return SPARK_CHARS[0].repeat(values.length);
  return values
    .map((v) => {
      if (v <= 0) return SPARK_CHARS[0];
      const idx = Math.min(SPARK_CHARS.length - 1, Math.max(0, Math.round((v / max) * (SPARK_CHARS.length - 1))));
      return SPARK_CHARS[idx];
    })
    .join("");
}

function downsample(values, targetLen) {
  if (values.length <= targetLen) return values;
  const out = [];
  for (let i = 0; i < targetLen; i += 1) {
    const start = Math.floor((i * values.length) / targetLen);
    const end = Math.floor(((i + 1) * values.length) / targetLen);
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += values[j];
    out.push(sum);
  }
  return out;
}

function fmtDeltaNum(v) {
  const abs = Math.abs(v);
  if (abs >= 10) return String(Math.round(v));
  const s = v.toFixed(1).replace(/\.0$/, "");
  return s === "-0" ? "0" : s;
}

function formatDeltaHeader(deltaPct) {
  if (deltaPct === null) return "▲ new vs prev";
  if (!isNum(deltaPct) || Math.abs(deltaPct) < 0.05) return "— 0% vs prev";
  const formatted = fmtDeltaNum(deltaPct);
  return deltaPct > 0 ? `▲ +${formatted}% vs prev` : `▼ ${formatted}% vs prev`;
}

function formatDeltaShort(deltaPct) {
  if (deltaPct === null) return "new";
  if (!isNum(deltaPct) || Math.abs(deltaPct) < 0.05) return "0%";
  const formatted = fmtDeltaNum(deltaPct);
  return deltaPct > 0 ? `+${formatted}%` : `${formatted}%`;
}

function formatBucketLabel(rawLabel, windowLabel) {
  const ms = Date.parse(rawLabel);
  if (!Number.isFinite(ms)) {
    return truncate(clean(rawLabel || "-"), 6).padEnd(6);
  }
  const dt = new Date(ms);
  if (windowLabel === "7d" || windowLabel === "30d") {
    const mon = MONTHS[dt.getMonth()];
    const day = String(dt.getDate()).padStart(2, " ");
    return `${mon} ${day}`;
  }
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${hh}:${mm} `;
}

function shortenModel(name, maxLen = 12) {
  let s = clean(name).replace(/-\d{8}$/, "");
  if (s.length > maxLen) {
    s = s.replace(/^(?:anthropic|openai|google)\//i, "").replace(/^claude-/i, "");
  }
  return truncate(s, maxLen);
}

function ago(fromIso, nowIso) {
  const from = Date.parse(fromIso);
  if (!Number.isFinite(from)) return null;
  const nowParsed = Date.parse(nowIso);
  const now = Number.isFinite(nowParsed) ? nowParsed : Date.now();
  const s = Math.max(0, Math.round((now - from) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function truncate(s, max) {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function quote(v) {
  return `"${String(v).replace(/"/g, "")}"`;
}

function renderComparisonBars(title, items, formatName, out) {
  if (!items.length) return;
  const rows = items.slice(0, 3).map((item) => ({
    label: formatName(item.name).padEnd(12),
    bar: bar(item.sharePct, 10, true),
    share: pct(item.sharePct).padStart(4),
    cost: usd(item.costUsd),
  }));
  const costWidth = Math.max(7, ...rows.map((r) => r.cost.length));
  out.push(`${title} | ${SECTION_STYLE}`);
  for (const r of rows) {
    out.push(`${r.label}  ${r.bar}  ${r.share}  ${r.cost.padStart(costWidth)} | ${MONO}`);
  }
}

// ---------- rendering ----------

function renderOk(d) {
  const tokens = d.tokens && typeof d.tokens === "object" ? d.tokens : {};
  const tIn = num(tokens.input);
  const tOut = num(tokens.output);
  const tCacheRead = num(tokens.cacheRead);
  const tCacheWrite = num(tokens.cacheWrite);
  const tTotal = tIn + tOut + tCacheRead + tCacheWrite;

  const traces = d.traces && typeof d.traces === "object" ? d.traces : {};
  const budget =
    SHOW_BUDGET && d.budget && typeof d.budget === "object" && num(d.budget.dailyUsd) > 0
      ? d.budget
      : null;
  const usedPct = budget ? num(budget.usedPct, (num(budget.spentTodayUsd) / num(budget.dailyUsd)) * 100) : null;
  const overBudget = SHOW_BUDGET && usedPct !== null && usedPct >= 90;
  // The contract carries errorRate as a 0..1 fraction (OverviewStats style).
  const errorRatePct = num(traces.errorRate) * 100;
  const stale = d.stale === true;
  const windowLabel = clean(d.window || WINDOW);

  const series = Array.isArray(d.series)
    ? d.series.filter((p) => p && typeof p === "object")
    : [];
  const seriesCosts = series.map((p) => Math.max(0, num(p.costUsd)));
  const seriesTraces = series.map((p) => Math.max(0, num(p.traces)));
  const useCostSeries = seriesCosts.some((v) => v > 0);
  const sparkValues = useCostSeries ? seriesCosts : seriesTraces;

  const comparison = d.comparison && typeof d.comparison === "object" ? d.comparison : null;
  const costDeltaPct = comparison ? (comparison.costDeltaPct === null ? null : isNum(comparison.costDeltaPct) ? comparison.costDeltaPct : undefined) : undefined;

  // Menu Bar Title (high-signal, compact)
  const miniMetric = series.length > 0 ? sparkline(downsample(sparkValues, 4)) : compact(tTotal);
  let title = overBudget
    ? `◆ ${usd(budget.spentTodayUsd ?? d.todayCostUsd)} / ${usdShort(budget.dailyUsd)} ⚠`
    : errorRatePct > 10
      ? `◆ ${usd(d.costUsd)} · ${miniMetric} ⚠`
      : `◆ ${usd(d.costUsd)} · ${miniMetric}`;
  if (stale) title = `⚠ ${title}`;
  title = truncate(title, TITLE_MAX);
  const alert = overBudget || errorRatePct > 10;

  const out = [];
  out.push(alert ? `${title} | color=${ALERT_COLOR}` : title);
  out.push("---");

  // 1. Spend & Comparison header
  let headerLine = `${usd(d.costUsd)} (${windowLabel})`;
  if (costDeltaPct !== undefined) {
    headerLine += `  ${formatDeltaHeader(costDeltaPct)}`;
  }
  let headerColor = "";
  if (errorRatePct > 10 || (isNum(costDeltaPct) && costDeltaPct > 25)) {
    headerColor = ` color=${ALERT_COLOR}`;
  } else if (isNum(costDeltaPct) && costDeltaPct < 0) {
    headerColor = ` color=${GOOD_COLOR}`;
  }
  out.push(`${headerLine} | ${MONO}${headerColor}`);

  // 2. Spend Trend Sparkline Chart (+ bucket-by-bucket submenu)
  if (series.length > 0) {
    const spark = sparkline(sparkValues);
    out.push(`Trend   ${spark}  ${usd(d.burnUsdPerHour)}/hr | ${MONO}`);
    const maxVal = Math.max(...sparkValues, 0);
    const bucketCosts = series.map((p) => usd(p.costUsd));
    const bucketCostWidth = Math.max(6, ...bucketCosts.map((c) => c.length));
    for (let i = 0; i < series.length; i += 1) {
      const point = series[i];
      const val = sparkValues[i];
      const relPct = maxVal > 0 ? (val / maxVal) * 100 : 0;
      const lbl = formatBucketLabel(point.label, windowLabel);
      const tCount = num(point.traces);
      out.push(
        `--${lbl}  ${bar(relPct, 8, val > 0)}  ${bucketCosts[i].padStart(bucketCostWidth)}  ${tCount}t | ${MONO}`,
      );
    }
  } else {
    out.push(`Burn    ${usd(d.burnUsdPerHour)}/hr | ${MONO}`);
  }

  // 3. Daily Budget Progress Bar (only when HEXTRAIL_SHOW_BUDGET=1)
  if (budget) {
    const spent = budget.spentTodayUsd ?? d.todayCostUsd;
    const budgetLine = `Budget  ${usd(spent)} / ${usdShort(budget.dailyUsd)}  ${bar(usedPct, 10)} ${pct(usedPct)}`;
    out.push(`${budgetLine} | ${MONO}${overBudget ? ` color=${ALERT_COLOR}` : ""}`);
  }

  // 4. Provider Comparison Bar Chart (up to 3 providers)
  const providers = Array.isArray(d.providers) && d.providers.length > 0
    ? d.providers.filter((p) => p && typeof p === "object" && p.name)
    : d.topProvider && typeof d.topProvider === "object" && d.topProvider.name
      ? [d.topProvider]
      : [];
  renderComparisonBars("Providers", providers, (name) => truncate(clean(name), 12), out);

  // 5. Model Comparison Bar Chart (up to 3 models)
  const models = Array.isArray(d.models) && d.models.length > 0
    ? d.models.filter((m) => m && typeof m === "object" && m.name)
    : d.topModel && typeof d.topModel === "object" && d.topModel.name
      ? [d.topModel]
      : [];
  renderComparisonBars("Models", models, (name) => shortenModel(name, 12), out);

  // 6. Cache Efficiency Bar (when tokens > 0)
  if (tTotal > 0) {
    const fallbackDenom = Math.max(tIn, tCacheRead + tCacheWrite);
    const cacheHit = isNum(d.cacheHitPct)
      ? d.cacheHitPct
      : fallbackDenom > 0
        ? Math.min(100, (tCacheRead / fallbackDenom) * 100)
        : 0;
    out.push(
      `Cache   ${bar(cacheHit, 10, cacheHit > 0)}  ${pct(cacheHit).padStart(3)} hit  · ${compact(tTotal)} | ${MONO}`,
    );
  }

  out.push("---");

  // Primary actions
  out.push(`Open Live HUD | href=${BASE_URL}/widget?window=${encodeURIComponent(windowLabel)}`);
  out.push(`Open Dashboard | href=${BASE_URL}/overview`);

  // Secondary details & actions tucked into `⋯ More`
  const errCount = num(traces.error);
  const synced = d.syncedAt ? ago(d.syncedAt, d.generatedAt) : null;

  out.push("⋯ More");

  out.push("--Token Breakdown");
  out.push(`----Input        ${tIn.toLocaleString("en-US")} | ${MONO}`);
  out.push(`----Output       ${tOut.toLocaleString("en-US")} | ${MONO}`);
  out.push(`----Cache read   ${tCacheRead.toLocaleString("en-US")} | ${MONO}`);
  out.push(`----Cache write  ${tCacheWrite.toLocaleString("en-US")} | ${MONO}`);
  out.push(`----Total        ${tTotal.toLocaleString("en-US")} | ${MONO}`);

  out.push("--Trace Health");
  out.push(`----${num(traces.ok)} ok · ${errCount} error · ${num(traces.running)} running | ${MONO}`);
  out.push(
    `----Error rate   ${errorRatePct.toFixed(1)}% (${num(traces.total)} total) | ${MONO}${errorRatePct > 10 ? ` color=${ALERT_COLOR}` : ""}`,
  );

  out.push("--Period Comparison");
  if (comparison) {
    out.push(
      `----Cost    ${usd(d.costUsd)} vs ${usd(comparison.prevCostUsd)} (${formatDeltaShort(comparison.costDeltaPct)}) | ${MONO}`,
    );
    out.push(
      `----Traces  ${num(traces.total)} vs ${num(comparison.prevTraces)} (${formatDeltaShort(comparison.tracesDeltaPct)}) | ${MONO}`,
    );
    out.push(
      `----Tokens  ${compact(tTotal)} vs ${compact(comparison.prevTokens)} (${formatDeltaShort(comparison.tokensDeltaPct)}) | ${MONO}`,
    );
  } else {
    out.push(`----Comparison unavailable | ${MONO}`);
  }

  out.push("--Sync Status");
  if (stale) {
    out.push(`----Stale ⚠${synced ? ` (last ${synced})` : ""} | ${MONO} color=${ALERT_COLOR}`);
  } else {
    out.push(`----Synced ${synced ?? "never"} | ${MONO}`);
  }

  out.push("-----");
  if (PLUGIN_PATH) {
    out.push(`--Copy JSON | bash=${quote(PLUGIN_PATH)} param1=--copy terminal=false`);
  }
  out.push("--Refresh | refresh=true");

  return out;
}

function renderProblem(problem) {
  const out = [];
  const title = problem.kind === "offline" ? "◆ offline" : "◆ error";
  out.push(`${title} | color=${ALERT_COLOR}`);
  out.push("---");
  if (problem.kind === "offline") {
    out.push(`Hextrail server not reachable at ${clean(BASE_URL)}`);
    out.push("Start it: pnpm dev (or hextrail)");
    out.push("--hextrail CLI listens on :3737, set HEXTRAIL_BASE_URL=http://127.0.0.1:3737");
  } else {
    out.push(clean(problem.reason));
    out.push(`--${clean(widgetUrl)}`);
    if (problem.reason.includes("401")) {
      out.push("--The widget supports localhost / no-password mode only");
    }
  }
  out.push("---");
  out.push(...problemActions(problem.kind !== "offline"));
  return out;
}

function problemActions(reachable) {
  const out = [];
  if (reachable) {
    out.push(`Open Live HUD | href=${BASE_URL}/widget?window=${encodeURIComponent(WINDOW)}`);
    out.push(`Open Dashboard | href=${BASE_URL}/overview`);
  }
  if (reachable && PLUGIN_PATH) {
    out.push(`Copy JSON | bash=${quote(PLUGIN_PATH)} param1=--copy terminal=false`);
  }
  out.push(reachable ? "Refresh | refresh=true" : "Retry | refresh=true");
  return out;
}

// ---------- main ----------

async function main() {
  const result = await fetchWidget();
  if (process.argv.includes("--copy")) {
    process.stdout.write(
      result.kind === "offline"
        ? `${JSON.stringify({ error: { code: "unreachable", url: widgetUrl } })}\n`
        : result.text,
    );
    return;
  }
  const lines = result.kind === "ok" ? renderOk(result.data) : renderProblem(result);
  process.stdout.write(`${lines.join("\n")}\n`);
}

main()
  .catch(() => {
    // Last resort: keep SwiftBar output valid no matter what went wrong.
    process.stdout.write(`◆ error | color=${ALERT_COLOR}\n---\nUnreadable response\nRetry | refresh=true\n`);
  })
  .finally(() => {
    process.exitCode = 0;
  });
