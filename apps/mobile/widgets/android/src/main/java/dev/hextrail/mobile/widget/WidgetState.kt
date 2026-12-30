package dev.hextrail.mobile.widget

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToInt

/**
 * Shared storage keys and constants matching `docs/agent-monitor-phase3-contract.md`.
 */
object HextrailWidgetConfigKeys {
    const val PREFS_NAME = "hextrail_widget_prefs"
    const val SECURE_PREFS_NAME = "hextrail_widget_secure_prefs"
    const val KEYSTORE_ALIAS = "hextrail_widget_token_aes_v1"

    const val KEY_WIDGET_TOKEN = "hextrail.widget.token.v1"
    const val KEY_TS_URL = "hextrail.widget.tsUrl"
    const val KEY_LAN_URL = "hextrail.widget.lanUrl"
    const val KEY_HOST_NAME = "hextrail.widget.hostName"
    const val KEY_SPKI_FP = "hextrail.widget.spkiFp"
    const val KEY_ETAG = "hextrail.widget.etag"
    const val KEY_LAST_SUMMARY_JSON = "hextrail.widget.lastSummaryJson"
    const val KEY_LAST_FETCHED_AT_MS = "hextrail.widget.lastFetchedAtMs"
    const val KEY_OFF_NETWORK = "hextrail.widget.offNetwork"
    const val KEY_AUTH_FAILED = "hextrail.widget.authFailed"

    const val URL_SCHEME = "t3app"
}

/**
 * Thread statuses matching `SUMMARY_STATUS_ORDER` in `apps/daemon/src/server.ts`.
 */
enum class ThreadStatus(
    val wireValue: String,
    val sortRank: Int,
    val badgeLabel: String,
) {
    WAITING_APPROVAL("waiting_approval", 0, "Needs Approval"),
    RUNNING("running", 1, "Running"),
    ERROR("error", 2, "Error"),
    IDLE("idle", 3, "Idle"),
    INTERRUPTED("interrupted", 4, "Interrupted"),
    ARCHIVED("archived", 5, "Archived"),
    UNKNOWN("unknown", 6, "Status");

    val isActive: Boolean
        get() = this == WAITING_APPROVAL || this == RUNNING || this == ERROR

    companion object {
        fun fromWire(raw: String?): ThreadStatus =
            entries.firstOrNull { it.wireValue == raw } ?: UNKNOWN
    }
}

data class SummaryHost(
    val name: String,
    val online: Boolean,
)

data class SummaryCounts(
    val waitingApproval: Int = 0,
    val running: Int = 0,
    val error: Int = 0,
    val idle: Int = 0,
)

data class SummaryItem(
    val id: String,
    val title: String,
    val repo: String,
    val branch: String,
    val status: ThreadStatus,
    val updatedAt: Long,
)

data class WidgetStats(
    val inputTokens: Long = 0L,
    val outputTokens: Long = 0L,
    val cacheReadTokens: Long = 0L,
    val cacheWriteTokens: Long = 0L,
    val totalTokens: Long = 0L,
    val cacheHitRate: Double = 0.0,
    val turns: Int = 0,
    val reportedCostUsd: Double = 0.0,
    val estimatedCostUsd: Double = 0.0,
    val totalCostUsd: Double = 0.0,
    val toolCalls: Int = 0,
    val approvalRequests: Int = 0,
    val errors: Int = 0,
) {
    companion object {
        fun fromJson(obj: JSONObject?): WidgetStats? {
            if (obj == null) return null
            return WidgetStats(
                inputTokens = obj.optLong("inputTokens", 0L).coerceAtLeast(0L),
                outputTokens = obj.optLong("outputTokens", 0L).coerceAtLeast(0L),
                cacheReadTokens = obj.optLong("cacheReadTokens", 0L).coerceAtLeast(0L),
                cacheWriteTokens = obj.optLong("cacheWriteTokens", 0L).coerceAtLeast(0L),
                totalTokens = obj.optLong("totalTokens", 0L).coerceAtLeast(0L),
                cacheHitRate = safeFiniteDouble(obj.optDouble("cacheHitRate", 0.0)).coerceIn(0.0, 1.0),
                turns = obj.optInt("turns", 0).coerceAtLeast(0),
                reportedCostUsd = safeFiniteDouble(obj.optDouble("reportedCostUsd", 0.0)).coerceAtLeast(0.0),
                estimatedCostUsd = safeFiniteDouble(obj.optDouble("estimatedCostUsd", 0.0)).coerceAtLeast(0.0),
                totalCostUsd = safeFiniteDouble(obj.optDouble("totalCostUsd", 0.0)).coerceAtLeast(0.0),
                toolCalls = obj.optInt("toolCalls", 0).coerceAtLeast(0),
                approvalRequests = obj.optInt("approvalRequests", 0).coerceAtLeast(0),
                errors = obj.optInt("errors", 0).coerceAtLeast(0),
            )
        }

        private fun safeFiniteDouble(value: Double): Double =
            if (value.isFinite()) value else 0.0
    }
}

/** Tokens of one provider; `provider` is the protocol id, such as `claude_code`. */
data class ProviderTokens(val provider: String, val tokens: Long)

/**
 * One UTC day; `tokens` is null for a day the saved summary does not cover. `parts` is empty
 * when the host does not send a split by provider.
 */
data class DayTokens(
    val weekday: String,
    val tokens: Long?,
    val parts: List<ProviderTokens> = emptyList(),
)

/** Total tokens per consecutive UTC day, oldest first, ending on `lastDay` (YYYY-MM-DD). */
data class TokensByDay(
    val lastDayMs: Long,
    val totals: List<Long>,
    val byProvider: Map<String, List<Long>> = emptyMap(),
) {

    /**
     * The seven days ending today. A summary saved on an earlier day shifts left, so days that
     * passed without a refresh stay unknown instead of showing old numbers as current.
     */
    fun lastSevenDays(nowMs: Long): List<DayTokens> {
        val today = nowMs / DAY_MS
        val lastDay = lastDayMs / DAY_MS
        val weekday = utcFormat("EEE")
        return (today - 6..today).map { day ->
            val index = (totals.lastIndex - (lastDay - day)).toInt()
            DayTokens(
                weekday = weekday.format(Date(day * DAY_MS)),
                tokens = totals.getOrNull(index),
                parts = byProvider.mapNotNull { (provider, values) ->
                    values.getOrNull(index)?.takeIf { it > 0L }?.let { ProviderTokens(provider, it) }
                },
            )
        }
    }

    companion object {
        private const val DAY_MS = 86_400_000L

        private fun utcFormat(pattern: String) =
            SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }

        fun fromJson(obj: JSONObject?): TokensByDay? {
            val totals = obj?.optJSONArray("totals") ?: return null
            if (totals.length() == 0) return null
            val lastDay = runCatching { utcFormat("yyyy-MM-dd").parse(obj.getString("lastDay")) }
                .getOrNull() ?: return null
            val split = obj.optJSONArray("byProvider")
            return TokensByDay(
                lastDayMs = lastDay.time,
                totals = totals.toTokenList(),
                byProvider = buildMap {
                    for (i in 0 until (split?.length() ?: 0)) {
                        val row = split?.optJSONObject(i) ?: continue
                        val values = row.optJSONArray("totals")?.toTokenList() ?: continue
                        // Rows must cover the same days as `totals`.
                        if (values.size == totals.length()) put(row.optString("provider"), values)
                    }
                },
            )
        }

        private fun JSONArray.toTokenList(): List<Long> =
            List(length()) { optLong(it, 0L).coerceAtLeast(0L) }
    }
}

data class SummaryResponse(
    val ts: Long,
    val host: SummaryHost,
    val counts: SummaryCounts,
    val items: List<SummaryItem>,
    val stats: WidgetStats? = null,
    val tokensByDay: TokensByDay? = null,
)

object FreshnessThresholds {
    const val STALE_AFTER_MS: Long = 2 * 60 * 1000L       // 2 minutes
    const val ASLEEP_AFTER_MS: Long = 15 * 60 * 1000L     // 15 minutes
    const val REFRESH_INTERVAL_MINUTES: Long = 15L        // 15-30 min baseline
}

enum class FreshnessState {
    FRESH,
    STALE,
    ASLEEP,
    UNCONFIGURED,
}

data class WidgetSnapshot(
    val summary: SummaryResponse? = null,
    val fallbackHostName: String = "Host",
    val lastFetchedAtMs: Long? = null,
    val connectionRefused: Boolean = false,
    val authRequired: Boolean = false,
    /** The last refresh was skipped because the phone was not on the host's local network. */
    val offNetwork: Boolean = false,
) {
    val hostDisplayName: String
        get() {
            val raw = summary?.host?.name ?: fallbackHostName
            val clean = WidgetFormatting.sanitizeDisplayText(raw, 32)
            return clean.ifEmpty { "Host" }
        }

    fun freshness(nowMs: Long): FreshnessState {
        if (authRequired) return FreshnessState.UNCONFIGURED
        if (connectionRefused || offNetwork) return FreshnessState.ASLEEP
        val currentSummary = summary ?: return FreshnessState.ASLEEP
        val fetchedAt = lastFetchedAtMs ?: return FreshnessState.ASLEEP
        if (!currentSummary.host.online) return FreshnessState.ASLEEP

        val ageMs = (nowMs - fetchedAt).coerceAtLeast(0L)
        return when {
            ageMs >= FreshnessThresholds.ASLEEP_AFTER_MS -> FreshnessState.ASLEEP
            ageMs >= FreshnessThresholds.STALE_AFTER_MS -> FreshnessState.STALE
            else -> FreshnessState.FRESH
        }
    }

    fun isLive(nowMs: Long): Boolean =
        freshness(nowMs).let { it == FreshnessState.FRESH || it == FreshnessState.STALE }

    /** Why the numbers are not current, with their age when there are any. */
    fun offlineLabel(nowMs: Long): String {
        if (authRequired) return "Open app to pair"
        val fetchedAt = lastFetchedAtMs
            ?: return if (offNetwork) "Not on host network" else "Host asleep"
        return WidgetFormatting.formatLastSeen((nowMs - fetchedAt).coerceAtLeast(0L), true)
    }

    fun homeUri(): String =
        if (authRequired) WidgetDeepLinks.PAIR_URI else WidgetDeepLinks.STATS_URI

    companion object {
        fun unconfigured(hostName: String = "Hextrail"): WidgetSnapshot = WidgetSnapshot(
            summary = null,
            fallbackHostName = hostName,
            lastFetchedAtMs = null,
            connectionRefused = false,
            authRequired = true,
        )

        fun hostAsleep(
            cached: SummaryResponse?,
            fallbackHostName: String = "Host",
            lastFetchedAtMs: Long?,
        ): WidgetSnapshot = WidgetSnapshot(
            summary = cached,
            fallbackHostName = fallbackHostName,
            lastFetchedAtMs = lastFetchedAtMs,
            connectionRefused = true,
            authRequired = false,
        )
    }
}

object WidgetFormatting {
    fun formatLastSeen(ageMs: Long, isStaleOrAsleep: Boolean): String {
        val ageSeconds = (ageMs / 1000L).coerceAtLeast(0L)
        if (ageSeconds < 60L && !isStaleOrAsleep) {
            return "Just now"
        }
        val minutes = (ageSeconds / 60L).coerceAtLeast(1L)
        if (!isStaleOrAsleep) {
            return "${minutes}m ago"
        }
        if (minutes < 60L) {
            return "Last seen ${minutes}m ago"
        }
        val hours = minutes / 60L
        if (hours < 48L) {
            return "Last seen ${hours}h ago"
        }
        return "Last seen ${hours / 24L}d ago"
    }

    /**
     * Lock-screen defensive sanitizer: strips control chars/newlines and bounds length.
     * Never renders code snippets, filesystem paths, or shell commands.
     */
    fun sanitizeDisplayText(input: String, maxLength: Int): String {
        val cleaned = input
            .replace('\r', ' ')
            .replace('\n', ' ')
            .replace('\t', ' ')
            .trim()
        if (cleaned.length <= maxLength || maxLength <= 1) {
            return cleaned
        }
        return cleaned.substring(0, maxLength - 1) + "…"
    }

    /** Formats token counts compactly (e.g., `0`, `850`, `1.2K`, `45.6K`, `1.2M`, `1.5B`). */
    fun formatCompactTokens(tokens: Long): String {
        val clamped = tokens.coerceAtLeast(0L)
        if (clamped < 1_000L) {
            return clamped.toString()
        }
        if (clamped >= 999_500_000L) {
            return formatScaled(clamped.toDouble() / 1_000_000_000.0, "B")
        }
        if (clamped >= 999_500L) {
            return formatScaled(clamped.toDouble() / 1_000_000.0, "M")
        }
        return formatScaled(clamped.toDouble() / 1_000.0, "K")
    }

    /** Formats USD spend compactly (e.g., `$0.00`, `<$0.01`, `$0.42`, `$12.35`, `$1250`). */
    fun formatUsd(usd: Double): String {
        if (!usd.isFinite() || usd <= 0.0) {
            return "$0.00"
        }
        if (usd < 0.01) {
            return "<$0.01"
        }
        if (usd >= 1_000.0) {
            return String.format(Locale.US, "$%.0f", usd)
        }
        return String.format(Locale.US, "$%.2f", usd)
    }

    /** Formats a `0..1` ratio as a whole percentage (e.g., `0%`, `68%`, `100%`). */
    fun formatPercent(rate: Double): String {
        if (!rate.isFinite()) {
            return "0%"
        }
        val clamped = rate.coerceIn(0.0, 1.0)
        return "${(clamped * 100.0).roundToInt()}%"
    }

    private fun formatScaled(value: Double, suffix: String): String {
        if (value >= 100.0) {
            return String.format(Locale.US, "%.0f%s", value, suffix)
        }
        val formatted = String.format(Locale.US, "%.1f", value)
        val trimmed = if (formatted.endsWith(".0")) formatted.dropLast(2) else formatted
        return "$trimmed$suffix"
    }
}

object WidgetDeepLinks {
    const val STATS_URI = "${HextrailWidgetConfigKeys.URL_SCHEME}://stats"
    const val PAIR_URI = "${HextrailWidgetConfigKeys.URL_SCHEME}://pair"
}
