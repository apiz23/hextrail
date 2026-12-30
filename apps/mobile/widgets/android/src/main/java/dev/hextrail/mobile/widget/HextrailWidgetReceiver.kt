package dev.hextrail.mobile.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.updateAll

/**
 * Shared lifecycle for every Hextrail widget: one periodic refresh serves all of them and
 * stops when the last one is removed.
 */
abstract class HextrailBaseReceiver : GlanceAppWidgetReceiver() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, manager, appWidgetIds)
        HextrailWidgetRefreshWorker.schedulePeriodic(context)
        HextrailWidgetRefreshWorker.enqueueImmediate(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        if (!HextrailWidgets.anyPlaced(context)) {
            HextrailWidgetRefreshWorker.cancel(context)
        }
    }
}

/** Usage summary, 2x2 and 4x2. */
class HextrailWidgetReceiver : HextrailBaseReceiver() {
    override val glanceAppWidget: GlanceAppWidget = HextrailGlanceWidget()
}

class TodaySpendWidgetReceiver : HextrailBaseReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodaySpendWidget()
}

class WeeklyTokensWidgetReceiver : HextrailBaseReceiver() {
    override val glanceAppWidget: GlanceAppWidget = WeeklyTokensWidget()
}

internal object HextrailWidgets {
    private val receivers = listOf(
        HextrailWidgetReceiver::class.java,
        TodaySpendWidgetReceiver::class.java,
        WeeklyTokensWidgetReceiver::class.java,
    )

    fun anyPlaced(context: Context): Boolean {
        val manager = AppWidgetManager.getInstance(context)
        return receivers.any { manager.getAppWidgetIds(ComponentName(context, it)).isNotEmpty() }
    }

    suspend fun updateAll(context: Context) {
        HextrailGlanceWidget().updateAll(context)
        TodaySpendWidget().updateAll(context)
        WeeklyTokensWidget().updateAll(context)
    }
}
