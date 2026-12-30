# Android Jetpack Glance Widget (`dev.hextrail.mobile.widget`)

Kotlin / Jetpack Glance sources for Hextrail's **monitor-only** home screen widgets.

| Widget | Size | Shows |
| --- | --- | --- |
| Hextrail | 2x2, 4x2 | Spend, tokens, cache hit and turns, last 24 hours |
| Spend today | 2x1 | Cost and tokens over the last 24 hours |
| Tokens, 7 days | 4x2 | Total tokens per UTC day |

Widgets refresh every 15 minutes, only on the host's own Wi-Fi or Ethernet network. Elsewhere
they show the summary saved on the phone, dimmed, with its age. The approval count is the
exception: an old count could hide a new request, so it shows a dash instead.

## Files

- `src/main/java/dev/hextrail/mobile/widget/WidgetState.kt` — `GET /api/summary` models (including optional aggregate `WidgetStats` + `JSONObject` parser for today's tokens/cost/cache/activity totals), `SUMMARY_STATUS_ORDER` sorting, freshness (`<2m` fresh, `2-15m` stale/paused, `>=15m` or connection refused `HOST ASLEEP`), priority hero mapping, compact stats formatters (`formatCompactTokens`, `formatUsd`, `formatPercent`), `t3app://thread/<id>` deep link builders, lock-screen sanitizer.
- `src/main/java/dev/hextrail/mobile/widget/SummaryRepository.kt` — `SharedPreferences` config/cache store, Android Keystore AES-256-GCM `KeystoreWidgetTokenStore`, HTTPS `GET /api/summary` client (parsing optional `stats` on both fresh fetches and cached summary JSON) with `Authorization: Bearer <widgetToken>`, `ETag`/`If-None-Match` (`304 Not Modified`), same-network check (`LocalNetwork.kt`), `SpkiPinningSocketFactory`, and fail-closed `401`/`403` handling.
- `src/main/java/dev/hextrail/mobile/widget/HextrailGlanceWidget.kt` — Responsive Jetpack Glance composables for Small (`2x2`: priority hero + compact `Today $X · Y tok` footer) and Medium (`4x2`: `Today $X · Y tok · Z% cache` stats strip above up to 3 thread rows) layouts with per-row `t3app://thread/<id>` deep links.
- `src/main/java/dev/hextrail/mobile/widget/FocusedWidgets.kt` — the four single-purpose widgets.
- `src/main/java/dev/hextrail/mobile/widget/LocalNetwork.kt` — finds the Wi-Fi or Ethernet network whose subnet contains the host.
- `src/main/java/dev/hextrail/mobile/widget/HextrailWidgetReceiver.kt` — one `GlanceAppWidgetReceiver` per widget; they share one periodic WorkManager refresh, canceled when the last widget is removed.
- `src/main/java/dev/hextrail/mobile/widget/HextrailWidgetRefreshWorker.kt` — `CoroutineWorker` polling every 15 minutes (`NetworkType.CONNECTED`) and updating all widget instances.
- `res/xml/*_info.xml` — `appwidget-provider` metadata per widget (30-minute OS fallback `updatePeriodMillis`).

## Automated Expo Prebuild & Bridge Integration

When using `npx expo prebuild --platform android` with the project's Expo config plugin and autolinked local module (`apps/mobile/modules/hextrail-widget-bridge`, `HextrailWidgetBridge`):

- **Config plugin automation:** automatically copies the widget Kotlin sources and `res/xml/*_info.xml`, adds the labels and descriptions to `strings.xml`, registers every receiver in `ANDROID_WIDGETS` in `AndroidManifest.xml`, and adds the Jetpack Glance (`androidx.glance:glance-appwidget`), WorkManager (`androidx.work:work-runtime-ktx`), and Compose Gradle configuration.
- **Automatic config sync:** on pair/revoke/reload, the local `HextrailWidgetBridge` module automatically writes `hextrail_widget_prefs` (`hextrail.widget.tsUrl`, `hextrail.widget.lanUrl`, `hextrail.widget.hostName`, `hextrail.widget.spkiFp`, `hextrail.widget.authFailed = false`), clears cached summary keys when the host's SPKI fingerprint changed (`hextrail.widget.lastSummaryJson`, `hextrail.widget.etag`, `hextrail.widget.lastFetchedAtMs`), encrypts `widgetToken` using Android Keystore AES-256-GCM (`hextrail_widget_token_aes_v1` -> `hextrail_widget_secure_prefs` key `hextrail.widget.token.v1`), clears everything on revoke, and broadcasts `AppWidgetManager.ACTION_APPWIDGET_UPDATE` to every placed Hextrail widget.

## Manual Integration Steps (Custom Native Prebuilds Only)

Follow these manual steps only if you are integrating into a custom native Android project without the Expo config plugin:

1. **Add Gradle dependencies** in `android/app/build.gradle`:
   ```groovy
   dependencies {
       implementation "androidx.glance:glance-appwidget:1.1.1"
       implementation "androidx.work:work-runtime-ktx:2.10.0"
   }
   ```
   Ensure Jetpack Compose compiler support is enabled for the module containing the Glance widget.
2. **Copy widget sources & resources:**
   - Copy `src/main/java/dev/hextrail/mobile/widget/*.kt` into `android/app/src/main/java/dev/hextrail/mobile/widget/`.
   - Copy `res/xml/*_info.xml` into `android/app/src/main/res/xml/`.
   - Add the strings returned by `widgetStringItems()` in `plugins/withHextrailWidgets.cjs` to `android/app/src/main/res/values/strings.xml`.
3. **Register each receiver (one per widget, with its own `*_info` resource) & deep link scheme in `AndroidManifest.xml`:**
   ```xml
   <receiver
       android:name="dev.hextrail.mobile.widget.HextrailWidgetReceiver"
       android:exported="true">
       <intent-filter>
           <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
       </intent-filter>
       <meta-data
           android:name="android.appwidget.provider"
           android:resource="@xml/hextrail_widget_info" />
   </receiver>
   ```
   Verify the main `Activity` has the `t3app` deep link `<intent-filter>` (configured by `"scheme": "t3app"` in `apps/mobile/app.json`).
4. **Mirror paired config from the main app:**
   - Use `HextrailWidgetBridge` (or write `hextrail_widget_prefs` + `KeystoreWidgetTokenStore(context).writeToken(widgetToken)` on pair, and `SummaryRepository(context).clearAll()` + `HextrailWidgets.updateAll(context)` on revoke).

## Refresh & Lock-Screen Rules

- Baseline polling runs every **15 minutes** via `WorkManager` (`PeriodicWorkRequest` + `NetworkType.CONNECTED`, host network only) with a 30-minute `updatePeriodMillis` OS fallback.
- Sends `If-None-Match` on every request so unchanged hosts return `304 Not Modified` with an empty body. The daemon preserves its `< 1536` byte `/api/summary` cap (`2048`-byte client defensive cap).
- Today stats (`WidgetStats`) are optional numeric aggregates only (muted on stale, hidden on `HOST ASLEEP` and fail-closed `PAIR REQUIRED`); zero raw prompts, code snippets, file paths, or raw commands are ever displayed on the widget surface.
