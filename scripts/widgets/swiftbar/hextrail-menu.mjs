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
const TIMEOUT_MS = 1500;
const ALERT_COLOR = "#e5484d";
const MONO = "font=Menlo size=12";
const TITLE_MAX = 40;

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

function bar(usedPct, width = 10) {
  const filled = Math.max(0, Math.min(width, Math.round((num(usedPct) / 100) * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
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

// ---------- rendering ----------

function renderOk(d) {
  const tokens = d.tokens && typeof d.tokens === "object" ? d.tokens : {};
  const tIn = num(tokens.input);
  const tOut = num(tokens.output);
  const tCacheRead = num(tokens.cacheRead);
  const tCacheWrite = num(tokens.cacheWrite);
  const tTotal = tIn + tOut + tCacheRead + tCacheWrite;

  const traces = d.traces && typeof d.traces === "object" ? d.traces : {};
  const budget = d.budget && typeof d.budget === "object" && num(d.budget.dailyUsd) > 0 ? d.budget : null;
  const usedPct = budget ? num(budget.usedPct, (num(budget.spentTodayUsd) / num(budget.dailyUsd)) * 100) : null;
  const overBudget = usedPct !== null && usedPct >= 90;
  // The contract carries errorRate as a 0..1 fraction (OverviewStats style).
  const errorRatePct = num(traces.errorRate) * 100;
  const stale = d.stale === true;
  const windowLabel = clean(d.window || WINDOW);

  let title = overBudget
    ? `◆ ${usd(budget.spentTodayUsd ?? d.todayCostUsd)} / ${usdShort(budget.dailyUsd)} ⚠`
    : `◆ ${usd(d.costUsd)} · ${compact(tTotal)}`;
  if (stale) title = `⚠ ${title}`;
  title = truncate(title, TITLE_MAX);
  const alert = overBudget || errorRatePct > 10;

  const out = [];
  out.push(alert ? `${title} | color=${ALERT_COLOR}` : title);
  out.push("---");

  // Summary
  let summary = `${usd(d.costUsd)} last ${windowLabel} · ${num(traces.total)} traces`;
  const errCount = num(traces.error);
  if (errCount > 0) summary += ` (${errCount} err)`;
  out.push(`${summary} | ${MONO}${errorRatePct > 10 ? ` color=${ALERT_COLOR}` : ""}`);
  if (num(traces.running) > 0 || errCount > 0) {
    out.push(`--${num(traces.ok)} ok · ${errCount} error · ${num(traces.running)} running | ${MONO}`);
    out.push(`--Error rate ${errorRatePct.toFixed(1)}% | ${MONO}`);
  }
  if (isNum(d.todayCostUsd)) out.push(`--Today ${usd(d.todayCostUsd)} | ${MONO}`);

  // Budget
  if (budget) {
    const line = `Budget  ${usd(budget.spentTodayUsd ?? d.todayCostUsd)} of ${usd(budget.dailyUsd)}  ${bar(usedPct)} ${pct(usedPct)}`;
    out.push(`${line} | ${MONO}${overBudget ? ` color=${ALERT_COLOR}` : ""}`);
    if (isNum(budget.remainingUsd)) out.push(`--${usd(budget.remainingUsd)} left today | ${MONO}`);
  } else {
    out.push(`Budget  not set | ${MONO}`);
  }

  // Tokens
  out.push(
    `Tokens  ${compact(tIn)} in · ${compact(tOut)} out · ${compact(tCacheRead)} cache | ${MONO}`,
  );
  out.push(`--Input        ${tIn.toLocaleString("en-US")} | ${MONO}`);
  out.push(`--Output       ${tOut.toLocaleString("en-US")} | ${MONO}`);
  out.push(`--Cache read   ${tCacheRead.toLocaleString("en-US")} | ${MONO}`);
  out.push(`--Cache write  ${tCacheWrite.toLocaleString("en-US")} | ${MONO}`);
  out.push(`--Total        ${tTotal.toLocaleString("en-US")} | ${MONO}`);

  // Burn + top model
  let burn = `Burn    ${usd(d.burnUsdPerHour)}/hr`;
  const topModel = d.topModel && typeof d.topModel === "object" && d.topModel.name ? d.topModel : null;
  if (topModel) burn += ` · top ${clean(topModel.name)} (${pct(topModel.sharePct)})`;
  out.push(`${truncate(burn, 60)} | ${MONO}`);
  if (topModel) out.push(`--Top model     ${clean(topModel.name)} ${usd(topModel.costUsd)} | ${MONO}`);
  const topProvider = d.topProvider && typeof d.topProvider === "object" && d.topProvider.name ? d.topProvider : null;
  if (topProvider) {
    out.push(`--Top provider  ${clean(topProvider.name)} ${usd(topProvider.costUsd)} (${pct(topProvider.sharePct)}) | ${MONO}`);
  }

  // Sync
  const synced = d.syncedAt ? ago(d.syncedAt, d.generatedAt) : null;
  if (stale) {
    out.push(`Sync    stale${synced ? ` (last ${synced})` : ""} ⚠ | ${MONO} color=${ALERT_COLOR}`);
  } else {
    out.push(`Sync    ${synced ?? "never"} | ${MONO}`);
  }

  out.push("---");
  out.push(...actions(true));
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
  out.push(...actions(problem.kind !== "offline"));
  return out;
}

function actions(reachable) {
  const out = [];
  if (reachable) out.push(`Open dashboard | href=${BASE_URL}/overview`);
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
