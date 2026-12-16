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
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/**
 * Monitor-only Jetpack Glance widget supporting Small (2x2) and Medium (4x2) layouts.
 * Zero code snippets, file paths, or raw commands are rendered on the widget surface.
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

private object WidgetColors {
    val bg = Color(0xFF0B0E14)
    val surface = Color(0xFF131822)
    val border = Color(0xFF252E42)
    val textPrimary = Color(0xFFF3F6FC)
    val textSecondary = Color(0xFF9AA7BD)
    val textMuted = Color(0xFF69758B)
    val accent = Color(0xFF5B8DEF)
    val success = Color(0xFF34D399)
    val warning = Color(0xFFFBBF24)
    val danger = Color(0xFFF87171)

    fun forHero(tone: HeroTone): Color = when (tone) {
        HeroTone.WARNING -> warning
        HeroTone.RUNNING -> accent
        HeroTone.ERROR -> danger
        HeroTone.IDLE -> success
        HeroTone.MUTED -> textMuted
    }

    fun forStatus(status: ThreadStatus, muted: Boolean): Color {
        if (muted) return textMuted
        return when (status) {
            ThreadStatus.WAITING_APPROVAL -> warning
            ThreadStatus.RUNNING -> accent
            ThreadStatus.ERROR -> danger
            ThreadStatus.IDLE -> success
            ThreadStatus.INTERRUPTED, ThreadStatus.ARCHIVED, ThreadStatus.UNKNOWN -> textMuted
        }
    }

    fun forHostDot(freshness: FreshnessState): Color = when (freshness) {
        FreshnessState.FRESH -> success
        FreshnessState.STALE -> warning.copy(alpha = 0.65f)
        FreshnessState.ASLEEP, FreshnessState.UNCONFIGURED -> textMuted
    }
}

private fun deepLinkIntent(uri: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(uri)).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }

@Composable
private fun SmallWidgetContent(
    snapshot: WidgetSnapshot,
    nowMs: Long,
) {
    val freshness = snapshot.freshness(nowMs)
    val hero = snapshot.hero(nowMs)
    val stats = snapshot.visibleStats(nowMs)
    val topItem = if (freshness == FreshnessState.ASLEEP || freshness == FreshnessState.UNCONFIGURED) {
        null
    } else {
        snapshot.sortedItems().firstOrNull()
    }

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetColors.bg)
            .cornerRadius(16.dp)
            .padding(12.dp)
            .clickable(actionStartActivity(deepLinkIntent(snapshot.primaryDeepLink(nowMs)))),
        verticalAlignment = Alignment.Top,
    ) {
        // Host header row
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StatusDot(color = WidgetColors.forHostDot(freshness), sizeDp = 7)
            Spacer(modifier = GlanceModifier.width(6.dp))
            Text(
                text = snapshot.hostDisplayName,
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.textSecondary),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                ),
            )
            if (hero.showPausedIndicator) {
                Spacer(modifier = GlanceModifier.defaultWeight())
                Text(
                    text = "⏸",
                    style = TextStyle(
                        color = ColorProvider(WidgetColors.textMuted),
                        fontSize = 10.sp,
                    ),
                )
            }
        }

        Spacer(modifier = GlanceModifier.defaultWeight())

        // Priority hero metric
        Text(
            text = hero.text,
            maxLines = 2,
            style = TextStyle(
                color = ColorProvider(WidgetColors.forHero(hero.tone)),
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
            ),
        )

        Spacer(modifier = GlanceModifier.height(4.dp))

        // Top redacted thread title (no code, paths, or commands)
        if (topItem != null) {
            Text(
                text = WidgetFormatting.sanitizeDisplayText(topItem.title, 48),
                maxLines = if (stats != null) 1 else 2,
                style = TextStyle(
                    color = ColorProvider(
                        if (freshness == FreshnessState.STALE) WidgetColors.textMuted else WidgetColors.textPrimary,
                    ),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                ),
            )
        } else if (freshness == FreshnessState.ASLEEP) {
            Text(
                text = "Daemon unreachable",
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.textMuted),
                    fontSize = 11.sp,
                ),
            )
        }

        Spacer(modifier = GlanceModifier.defaultWeight())

        // Today aggregate stats footer (aggregates only; no code, paths, or commands)
        if (stats != null) {
            Text(
                text = WidgetFormatting.formatSmallStatsLine(stats),
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(
                        if (freshness == FreshnessState.STALE) WidgetColors.textMuted else WidgetColors.textSecondary,
                    ),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Medium,
                ),
            )
            Spacer(modifier = GlanceModifier.height(2.dp))
        }

        // Freshness footer
        Text(
            text = snapshot.freshnessFooter(nowMs),
            maxLines = 1,
            style = TextStyle(
                color = ColorProvider(WidgetColors.textMuted),
                fontSize = 10.sp,
            ),
        )
    }
}

@Composable
private fun MediumWidgetContent(
    snapshot: WidgetSnapshot,
    nowMs: Long,
) {
    val freshness = snapshot.freshness(nowMs)
    val hero = snapshot.hero(nowMs)
    val counts = snapshot.summary?.counts ?: SummaryCounts()
    val stats = snapshot.visibleStats(nowMs)
    val isMuted = freshness != FreshnessState.FRESH
    val rows = if (freshness == FreshnessState.UNCONFIGURED || freshness == FreshnessState.ASLEEP) {
        emptyList()
    } else {
        snapshot.sortedItems().take(3)
    }

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(WidgetColors.bg)
            .cornerRadius(16.dp)
            .padding(12.dp)
            .clickable(actionStartActivity(deepLinkIntent(snapshot.primaryDeepLink(nowMs)))),
    ) {
        // Host header + counts strip
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            StatusDot(color = WidgetColors.forHostDot(freshness), sizeDp = 7)
            Spacer(modifier = GlanceModifier.width(6.dp))
            Text(
                text = snapshot.hostDisplayName,
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.textPrimary),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                ),
            )
            if (hero.showPausedIndicator) {
                Spacer(modifier = GlanceModifier.width(4.dp))
                Text(
                    text = "⏸",
                    style = TextStyle(
                        color = ColorProvider(WidgetColors.textMuted),
                        fontSize = 10.sp,
                    ),
                )
            }
            Spacer(modifier = GlanceModifier.defaultWeight())

            if (freshness == FreshnessState.FRESH || freshness == FreshnessState.STALE) {
                CountChip(
                    count = counts.waitingApproval,
                    label = "APR",
                    activeColor = if (isMuted) WidgetColors.textMuted else WidgetColors.warning,
                )
                Spacer(modifier = GlanceModifier.width(6.dp))
                CountChip(
                    count = counts.running,
                    label = "RUN",
                    activeColor = if (isMuted) WidgetColors.textMuted else WidgetColors.accent,
                )
                Spacer(modifier = GlanceModifier.width(6.dp))
                CountChip(
                    count = counts.error,
                    label = "ERR",
                    activeColor = if (isMuted) WidgetColors.textMuted else WidgetColors.danger,
                )
                Spacer(modifier = GlanceModifier.width(6.dp))
                CountChip(
                    count = counts.idle,
                    label = "IDL",
                    activeColor = WidgetColors.textMuted,
                )
            } else {
                Text(
                    text = hero.text,
                    maxLines = 1,
                    style = TextStyle(
                        color = ColorProvider(WidgetColors.forHero(hero.tone)),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    ),
                )
            }
        }

        Spacer(modifier = GlanceModifier.height(4.dp))
        Box(
            modifier = GlanceModifier
                .fillMaxWidth()
                .height(1.dp)
                .background(WidgetColors.border),
        ) {}
        Spacer(modifier = GlanceModifier.height(4.dp))

        // Today aggregate stats strip (aggregates only; no code, paths, or commands)
        if (stats != null) {
            Row(
                modifier = GlanceModifier
                    .fillMaxWidth()
                    .background(WidgetColors.surface)
                    .cornerRadius(6.dp)
                    .padding(horizontal = 8.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = WidgetFormatting.formatMediumStatsLine(stats),
                    maxLines = 1,
                    style = TextStyle(
                        color = ColorProvider(
                            if (isMuted) WidgetColors.textMuted else WidgetColors.textSecondary,
                        ),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Medium,
                    ),
                )
            }
            Spacer(modifier = GlanceModifier.height(4.dp))
        }

        if (rows.isEmpty()) {
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = hero.text,
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.forHero(hero.tone)),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                ),
            )
            Spacer(modifier = GlanceModifier.height(2.dp))
            Text(
                text = when (freshness) {
                    FreshnessState.UNCONFIGURED -> "Open Hextrail to scan pairing QR"
                    FreshnessState.ASLEEP -> "Host asleep — polling every 15–30 min"
                    FreshnessState.FRESH, FreshnessState.STALE -> "No active agent threads"
                },
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.textMuted),
                    fontSize = 11.sp,
                ),
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
        } else {
            rows.forEachIndexed { index, item ->
                if (index > 0) {
                    Spacer(modifier = GlanceModifier.height(3.dp))
                }
                ThreadRow(item = item, isMuted = isMuted)
            }
            Spacer(modifier = GlanceModifier.defaultWeight())
        }

        // Footer
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = snapshot.freshnessFooter(nowMs),
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.textMuted),
                    fontSize = 10.sp,
                ),
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "Monitor Only",
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(WidgetColors.textMuted),
                    fontSize = 9.sp,
                ),
            )
        }
    }
}

@Composable
private fun ThreadRow(
    item: SummaryItem,
    isMuted: Boolean,
) {
    val subtitle = WidgetFormatting.repoBranchLine(item.repo, item.branch)
    Row(
        modifier = GlanceModifier
            .fillMaxWidth()
            .background(WidgetColors.surface)
            .cornerRadius(8.dp)
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .clickable(actionStartActivity(deepLinkIntent(WidgetDeepLinks.threadUri(item.id)))),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StatusDot(color = WidgetColors.forStatus(item.status, isMuted), sizeDp = 6)
        Spacer(modifier = GlanceModifier.width(8.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                text = WidgetFormatting.sanitizeDisplayText(item.title, 48),
                maxLines = 1,
                style = TextStyle(
                    color = ColorProvider(
                        if (isMuted) WidgetColors.textMuted else WidgetColors.textPrimary,
                    ),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium,
                ),
            )
            if (subtitle.isNotEmpty()) {
                Text(
                    text = subtitle,
                    maxLines = 1,
                    style = TextStyle(
                        color = ColorProvider(WidgetColors.textSecondary),
                        fontSize = 9.sp,
                    ),
                )
            }
        }
        Spacer(modifier = GlanceModifier.width(6.dp))
        Text(
            text = item.status.badgeLabel,
            maxLines = 1,
            style = TextStyle(
                color = ColorProvider(WidgetColors.forStatus(item.status, isMuted)),
                fontSize = 9.sp,
                fontWeight = FontWeight.Bold,
            ),
        )
    }
}

@Composable
private fun CountChip(
    count: Int,
    label: String,
    activeColor: Color,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = count.toString(),
            style = TextStyle(
                color = ColorProvider(if (count > 0) activeColor else WidgetColors.textMuted),
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
            ),
        )
        Spacer(modifier = GlanceModifier.width(2.dp))
        Text(
            text = label,
            style = TextStyle(
                color = ColorProvider(WidgetColors.textMuted),
                fontSize = 8.sp,
            ),
        )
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
