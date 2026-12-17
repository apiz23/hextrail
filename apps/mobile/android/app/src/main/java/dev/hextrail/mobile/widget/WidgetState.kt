package dev.hextrail.mobile.widget

import android.net.Uri
import org.json.JSONObject
import java.util.Locale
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

data class SummaryResponse(
    val ts: Long,
    val host: SummaryHost,
    val counts: SummaryCounts,
    val items: List<SummaryItem>,
    val stats: WidgetStats? = null,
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

enum class HeroTone {
    WARNING,
    RUNNING,
    ERROR,
    IDLE,
    MUTED,
}

data class HeroDisplay(
    val text: String,
    val tone: HeroTone,
    val showPausedIndicator: Boolean,
    val allowRunningAnimation: Boolean,
)

data class WidgetSnapshot(
    val summary: SummaryResponse? = null,
    val fallbackHostName: String = "Host",
    val lastFetchedAtMs: Long? = null,
    val connectionRefused: Boolean = false,
    val authRequired: Boolean = false,
) {
    val hostDisplayName: String
        get() {
            val raw = summary?.host?.name ?: fallbackHostName
            val clean = WidgetFormatting.sanitizeDisplayText(raw, 32)
            return clean.ifEmpty { "Host" }
        }

    fun freshness(nowMs: Long): FreshnessState {
        if (authRequired) return FreshnessState.UNCONFIGURED
        if (connectionRefused) return FreshnessState.ASLEEP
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

    fun sortedItems(): List<SummaryItem> {
        if (authRequired) return emptyList()
        val items = summary?.items ?: return emptyList()
        return WidgetFormatting.sortSummaryItems(items)
    }

    /**
     * Returns today's aggregate stats only when the host is reachable/fresh or stale
     * (hidden on `HOST ASLEEP` and fail-closed `PAIR REQUIRED`).
     */
    fun visibleStats(nowMs: Long): WidgetStats? {
        val state = freshness(nowMs)
        if (state != FreshnessState.FRESH && state != FreshnessState.STALE) {
            return null
        }
        return summary?.stats
    }

    fun hero(nowMs: Long): HeroDisplay {
        return when (val state = freshness(nowMs)) {
            FreshnessState.UNCONFIGURED -> HeroDisplay(
                text = "PAIR REQUIRED",
                tone = HeroTone.MUTED,
                showPausedIndicator = false,
                allowRunningAnimation = false,
            )

            FreshnessState.ASLEEP -> HeroDisplay(
                text = "HOST ASLEEP",
                tone = HeroTone.MUTED,
                showPausedIndicator = false,
                allowRunningAnimation = false,
            )

            FreshnessState.FRESH, FreshnessState.STALE -> {
                val counts = summary?.counts ?: SummaryCounts()
                val isStale = state == FreshnessState.STALE
                when {
                    counts.waitingApproval > 0 -> HeroDisplay(
                        text = "${counts.waitingApproval} NEEDS APPROVAL",
                        tone = if (isStale) HeroTone.MUTED else HeroTone.WARNING,
                        showPausedIndicator = isStale,
                        allowRunningAnimation = false,
                    )

                    counts.running > 0 -> HeroDisplay(
                        text = "${counts.running} RUNNING",
                        tone = if (isStale) HeroTone.MUTED else HeroTone.RUNNING,
                        showPausedIndicator = isStale,
                        allowRunningAnimation = !isStale,
                    )

                    counts.error > 0 -> HeroDisplay(
                        text = if (counts.error == 1) "1 ERROR" else "${counts.error} ERRORS",
                        tone = if (isStale) HeroTone.MUTED else HeroTone.ERROR,
                        showPausedIndicator = isStale,
                        allowRunningAnimation = false,
                    )

                    else -> HeroDisplay(
                        text = "ALL IDLE",
                        tone = if (isStale) HeroTone.MUTED else HeroTone.IDLE,
                        showPausedIndicator = isStale,
                        allowRunningAnimation = false,
                    )
                }
            }
        }
    }

    fun freshnessFooter(nowMs: Long): String {
        val state = freshness(nowMs)
        if (state == FreshnessState.UNCONFIGURED) {
            return "Open Hextrail to pair"
        }
        val fetchedAt = lastFetchedAtMs ?: return "Offline"
        val ageMs = (nowMs - fetchedAt).coerceAtLeast(0L)
        return WidgetFormatting.formatLastSeen(ageMs, isStaleOrAsleep = state != FreshnessState.FRESH)
    }

    fun primaryDeepLink(nowMs: Long): String {
        if (freshness(nowMs) == FreshnessState.UNCONFIGURED) {
            return WidgetDeepLinks.PAIR_URI
        }
        val top = sortedItems().firstOrNull()
        return if (top != null) {
            WidgetDeepLinks.threadUri(top.id)
        } else {
            WidgetDeepLinks.THREADS_URI
        }
    }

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
    fun sortSummaryItems(items: List<SummaryItem>): List<SummaryItem> =
        items.sortedWith(
            compareBy<SummaryItem> { it.status.sortRank }
                .thenByDescending { it.updatedAt }
                .thenBy { it.id },
        )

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
        return "Last seen ${hours}h ago"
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

    fun repoBranchLine(repo: String, branch: String): String {
        val safeRepo = sanitizeDisplayText(repo, 28)
        val safeBranch = sanitizeDisplayText(branch, 28)
        return when {
            safeRepo.isEmpty() && safeBranch.isEmpty() -> ""
            safeBranch.isEmpty() -> safeRepo
            safeRepo.isEmpty() -> safeBranch
            else -> "$safeRepo · $safeBranch"
        }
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

    /** Compact Small (2x2) footer stats line: `Today $0.42 · 1.2M tok`. */
    fun formatSmallStatsLine(stats: WidgetStats): String =
        "Today ${formatUsd(stats.totalCostUsd)} · ${formatCompactTokens(stats.totalTokens)} tok"

    /** Compact Medium (4x2) stats strip: `Today $0.42 · 1.2M tok · 68% cache`. */
    fun formatMediumStatsLine(stats: WidgetStats): String =
        "Today ${formatUsd(stats.totalCostUsd)} · ${formatCompactTokens(stats.totalTokens)} tok · ${formatPercent(stats.cacheHitRate)} cache"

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
    const val THREADS_URI = "${HextrailWidgetConfigKeys.URL_SCHEME}://threads"
    const val PAIR_URI = "${HextrailWidgetConfigKeys.URL_SCHEME}://pair"

    fun threadUri(id: String): String {
        val trimmed = id.trim()
        if (trimmed.isEmpty() || trimmed.contains('/')) {
            return THREADS_URI
        }
        val encoded = Uri.encode(trimmed)
        return "${HextrailWidgetConfigKeys.URL_SCHEME}://thread/$encoded"
    }
}
