package dev.hextrail.mobile.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/*
 * Single-purpose, view-only widgets. Each one renders the snapshot saved on the phone, so it
 * keeps showing the last known numbers (dimmed, with their age) away from the host network.
 */

/** 2x1: spend and tokens over the last 24 hours. */
class TodaySpendWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = SummaryRepository(context).loadCachedSnapshot()
        val nowMs = System.currentTimeMillis()
        provideContent { TodaySpendContent(snapshot, nowMs) }
    }
}

/** 4x2: total tokens per day for the last seven days. */
class WeeklyTokensWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = SummaryRepository(context).loadCachedSnapshot()
        val nowMs = System.currentTimeMillis()
        provideContent { WeeklyTokensContent(snapshot, nowMs) }
    }
}

@Composable
internal fun TodaySpendContent(snapshot: WidgetSnapshot, nowMs: Long) {
    val live = snapshot.isLive(nowMs)
    val stats = snapshot.summary?.stats

    WidgetSurface(uri = snapshot.homeUri()) {
        Value(
            text = if (stats != null) WidgetFormatting.formatUsd(stats.totalCostUsd) else "–",
            color = if (live) WidgetColors.textPrimary else WidgetColors.textMuted,
        )
        Label(
            text = if (live && stats != null) {
                "Today, ${WidgetFormatting.formatCompactTokens(stats.totalTokens)} tokens"
            } else {
                snapshot.offlineLabel(nowMs)
            },
            color = if (live) WidgetColors.textSecondary else WidgetColors.textMuted,
        )
    }
}

@Composable
internal fun WeeklyTokensContent(snapshot: WidgetSnapshot, nowMs: Long) {
    val live = snapshot.isLive(nowMs)
    val days = snapshot.summary?.tokensByDay?.lastSevenDays(nowMs)

    WidgetSurface(uri = snapshot.homeUri()) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Label("Tokens, 7 days", color = WidgetColors.textPrimary, bold = true, fontSize = 13.sp)
            Spacer(modifier = GlanceModifier.defaultWeight())
            if (days != null) {
                Label(
                    WidgetFormatting.formatCompactTokens(days.sumOf { it.tokens ?: 0L }),
                    color = WidgetColors.textSecondary,
                )
            }
        }
        if (days == null) {
            Spacer(modifier = GlanceModifier.defaultWeight())
            Label(if (snapshot.summary == null) snapshot.offlineLabel(nowMs) else "Update agentd on the host")
            Spacer(modifier = GlanceModifier.defaultWeight())
        } else {
            val peak = days.maxOf { it.tokens ?: 0L }.coerceAtLeast(1L)
            Row(
                modifier = GlanceModifier
                    .fillMaxWidth()
                    .defaultWeight()
                    .padding(top = 6.dp, bottom = 2.dp)
                    .semantics {
                        contentDescription = days.joinToString { day ->
                            val value = day.tokens?.let(WidgetFormatting::formatCompactTokens) ?: "no data"
                            "${day.weekday} $value"
                        }
                    },
                verticalAlignment = Alignment.Bottom,
            ) {
                days.forEach { day ->
                    DayBar(
                        day = day,
                        peak = peak,
                        live = live,
                        modifier = GlanceModifier.defaultWeight().fillMaxHeight(),
                    )
                }
            }
        }
        if (!live && days != null) Label(snapshot.offlineLabel(nowMs))
    }
}

@Composable
private fun DayBar(day: DayTokens, peak: Long, live: Boolean, modifier: GlanceModifier) {
    val tokens = day.tokens
    Column(
        modifier = modifier,
        verticalAlignment = Alignment.Bottom,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (tokens != null && tokens > 0L) {
            val height = (BAR_MAX_DP * tokens / peak).toInt().coerceAtLeast(2)
            Column(
                modifier = GlanceModifier
                    .width(18.dp)
                    .height(height.dp)
                    .cornerRadius(2.dp)
                    .background(WidgetColors.bar),
            ) {
                day.parts.forEachIndexed { index, part ->
                    val color = WidgetColors.forProvider(part.provider)
                    // The last part fills what rounding leaves over.
                    val size = if (index == day.parts.lastIndex) {
                        GlanceModifier.defaultWeight()
                    } else {
                        GlanceModifier.height((height * part.tokens.toFloat() / tokens).dp)
                    }
                    Box(
                        modifier = size
                            .fillMaxWidth()
                            .background(if (live) color else color.copy(alpha = 0.5f)),
                    ) {}
                }
            }
        }
        Spacer(modifier = GlanceModifier.height(4.dp))
        Label(if (tokens == null) "–" else day.weekday.take(1))
    }
}

private const val BAR_MAX_DP = 48L

@Composable
internal fun WidgetSurface(
    uri: String,
    content: @Composable androidx.glance.layout.ColumnScope.() -> Unit,
) {
    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetColors.bg)
            .cornerRadius(16.dp)
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .clickable(actionStartActivity(deepLinkIntent(uri))),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
internal fun Value(text: String, color: Color, fontSize: TextUnit = 22.sp) {
    Text(
        text = text,
        maxLines = 1,
        style = TextStyle(color = ColorProvider(color), fontSize = fontSize, fontWeight = FontWeight.Bold),
    )
}

@Composable
internal fun Label(
    text: String,
    color: Color = WidgetColors.textMuted,
    fontSize: TextUnit = 11.sp,
    bold: Boolean = false,
    maxLines: Int = 1,
) {
    Text(
        text = text,
        maxLines = maxLines,
        style = TextStyle(
            color = ColorProvider(color),
            fontSize = fontSize,
            fontWeight = if (bold) FontWeight.Bold else FontWeight.Medium,
        ),
    )
}
