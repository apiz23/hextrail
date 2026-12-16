package dev.hextrail.mobile.widget

import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver

/**
 * AppWidget broadcast receiver bridging Android's widget lifecycle to [HextrailGlanceWidget]
 * and scheduling periodic WorkManager summary refreshes (15–30 min baseline).
 */
class HextrailWidgetReceiver : GlanceAppWidgetReceiver() {

    override val glanceAppWidget: GlanceAppWidget = HextrailGlanceWidget()

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        HextrailWidgetRefreshWorker.schedulePeriodic(context)
        HextrailWidgetRefreshWorker.enqueueImmediate(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        HextrailWidgetRefreshWorker.cancel(context)
    }
}
