package dev.hextrail.mobile.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.size
import androidx.glance.layout.width

/**
 * Usage over the last 24 hours, Small (2x2) and Medium (4x2).
 * Away from the host it keeps showing the saved numbers, dimmed, with their age.
 */
class HextrailGlanceWidget : GlanceAppWidget() {

    override val sizeMode: SizeMode = SizeMode.Responsive(
        setOf(SMALL_SIZE, MEDIUM_SIZE),
    )

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val repository = SummaryRepository(context)
        val snapshot = repository.loadCachedSnapshot()
        val nowMs = System.currentTimeMillis()

        provideContent {
            val size = LocalSize.current
            if (size.width >= MEDIUM_SIZE.width) {
                MediumWidgetContent(snapshot = snapshot, nowMs = nowMs)
            } else {
                SmallWidgetContent(snapshot = snapshot, nowMs = nowMs)
            }
        }
    }

    companion object {
        private val SMALL_SIZE = DpSize(110.dp, 110.dp)
        private val MEDIUM_SIZE = DpSize(250.dp, 110.dp)
    }
}

internal object WidgetColors {
    val bg = Color(0xFF0E0E0E)
    val surface = Color(0xFF171717)
    val border = Color(0xFF262626)
    val textPrimary = Color(0xFFFAFAFA)
    val textSecondary = Color(0xFFA1A1A1)
    val textMuted = Color(0xFF8A8A8A)
    val bar = Color(0xFF737373)
    val accent = Color(0xFFE5E5E5)
    val success = Color(0xFF3ECB82)
    val warning = Color(0xFFF1BA4B)
    val danger = Color(0xFFFF6467)

    /** One fixed color per provider, the same as in the app and on the web. */
    fun forProvider(provider: String): Color = when (provider) {
        "claude_code" -> Color(0xFFE76624)
        "codex" -> Color(0xFF00A888)
        "opencode" -> Color(0xFFE24D8B)
        // The daemon reports Antigravity as `shell`.
        "shell" -> Color(0xFF9887EF)
        else -> textMuted
    }

    fun forHostDot(freshness: FreshnessState): Color = when (freshness) {
        FreshnessState.FRESH -> success
        FreshnessState.STALE -> warning.copy(alpha = 0.65f)
        FreshnessState.ASLEEP, FreshnessState.UNCONFIGURED -> textMuted
    }
}

internal fun deepLinkIntent(uri: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(uri)).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }

@Composable
private fun HostHeader(snapshot: WidgetSnapshot, nowMs: Long) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        StatusDot(color = WidgetColors.forHostDot(snapshot.freshness(nowMs)), sizeDp = 7)
        Spacer(modifier = GlanceModifier.width(6.dp))
        Label(snapshot.hostDisplayName, color = WidgetColors.textSecondary)
    }
}

@Composable
private fun TodaySpend(snapshot: WidgetSnapshot, nowMs: Long) {
    val stats = snapshot.summary?.stats
    Value(
        text = if (stats != null) WidgetFormatting.formatUsd(stats.totalCostUsd) else "–",
        color = if (snapshot.isLive(nowMs)) WidgetColors.textPrimary else WidgetColors.textMuted,
        fontSize = 26.sp,
    )
}

@Composable
internal fun SmallWidgetContent(snapshot: WidgetSnapshot, nowMs: Long) {
    val live = snapshot.isLive(nowMs)
    val stats = snapshot.summary?.stats
    WidgetSurface(uri = snapshot.homeUri()) {
        HostHeader(snapshot, nowMs)
        Spacer(modifier = GlanceModifier.defaultWeight())
        TodaySpend(snapshot, nowMs)
        if (stats != null) {
            Label(
                "${WidgetFormatting.formatCompactTokens(stats.totalTokens)} tokens",
                color = if (live) WidgetColors.textSecondary else WidgetColors.textMuted,
            )
        }
        Spacer(modifier = GlanceModifier.defaultWeight())
        Label(if (live) "Last 24 hours" else snapshot.offlineLabel(nowMs))
    }
}

@Composable
internal fun MediumWidgetContent(snapshot: WidgetSnapshot, nowMs: Long) {
    val live = snapshot.isLive(nowMs)
    val stats = snapshot.summary?.stats
    WidgetSurface(uri = snapshot.homeUri()) {
        HostHeader(snapshot, nowMs)
        Spacer(modifier = GlanceModifier.defaultWeight())
        TodaySpend(snapshot, nowMs)
        Label(if (live) "Last 24 hours" else snapshot.offlineLabel(nowMs))
        Spacer(modifier = GlanceModifier.defaultWeight())
        if (stats != null) {
            Row(modifier = GlanceModifier.fillMaxWidth()) {
                val cell = GlanceModifier.defaultWeight()
                Metric("Tokens", WidgetFormatting.formatCompactTokens(stats.totalTokens), live, cell)
                Metric("Cache hit", WidgetFormatting.formatPercent(stats.cacheHitRate), live, cell)
                Metric("Turns", stats.turns.toString(), live, cell)
            }
        }
    }
}

@Composable
private fun Metric(label: String, value: String, live: Boolean, modifier: GlanceModifier) {
    Column(modifier = modifier) {
        Label(
            value,
            color = if (live) WidgetColors.textPrimary else WidgetColors.textMuted,
            fontSize = 14.sp,
            bold = true,
        )
        Label(label)
    }
}

@Composable
private fun StatusDot(color: Color, sizeDp: Int) {
    Box(
        modifier = GlanceModifier
            .size(sizeDp.dp)
            .cornerRadius((sizeDp / 2).dp)
            .background(color),
    ) {}
}
