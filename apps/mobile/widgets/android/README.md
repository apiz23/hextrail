# Android Jetpack Glance Widget (`dev.hextrail.mobile.widget`)

Native Kotlin / Jetpack Glance source scaffold for Hextrail's **monitor-only** home screen widgets (Small `2x2` and Medium `4x2`).

## Files

- `src/main/java/dev/hextrail/mobile/widget/WidgetState.kt` — `GET /api/summary` models, `SUMMARY_STATUS_ORDER` sorting, freshness (`<2m` fresh, `2-15m` stale/paused, `>=15m` or connection refused `HOST ASLEEP`), priority hero mapping, `t3app://thread/<id>` deep link builders, lock-screen sanitizer.
- `src/main/java/dev/hextrail/mobile/widget/SummaryRepository.kt` — `SharedPreferences` config/cache store, Android Keystore AES-256-GCM `KeystoreWidgetTokenStore`, HTTPS `GET /api/summary` client with `Authorization: Bearer <widgetToken>`, `ETag`/`If-None-Match` (`304 Not Modified`), LAN -> Tailscale fallback, `SpkiPinningSocketFactory`, and fail-closed `401`/`403` handling.
- `src/main/java/dev/hextrail/mobile/widget/HextrailGlanceWidget.kt` — Responsive Jetpack Glance composables for Small (`2x2`) and Medium (`4x2`) layouts with per-row `t3app://thread/<id>` deep links.
- `src/main/java/dev/hextrail/mobile/widget/HextrailWidgetReceiver.kt` — `GlanceAppWidgetReceiver` scheduling/canceling periodic WorkManager refreshes.
- `src/main/java/dev/hextrail/mobile/widget/HextrailWidgetRefreshWorker.kt` — `CoroutineWorker` polling every 15 minutes (`NetworkType.CONNECTED`) and updating all widget instances.
- `res/xml/hextrail_widget_info.xml` — `appwidget-provider` metadata (2x2 default, horizontal resize to 4x2, 30-minute OS fallback `updatePeriodMillis`).

## Gradle & AndroidManifest Integration Steps

1. **Generate native project** (separate prebuild follow-up):
   - Run `npx expo prebuild --platform android` (or configure an Expo config plugin).
2. **Add Gradle dependencies** in `android/app/build.gradle`:
   ```groovy
   dependencies {
       implementation "androidx.glance:glance-appwidget:1.1.1"
       implementation "androidx.work:work-runtime-ktx:2.10.0"
   }
   ```
   Ensure Jetpack Compose compiler support is enabled for the module containing the Glance widget.
3. **Copy widget sources & resources:**
   - Copy `src/main/java/dev/hextrail/mobile/widget/*.kt` into `android/app/src/main/java/dev/hextrail/mobile/widget/`.
   - Copy `res/xml/hextrail_widget_info.xml` into `android/app/src/main/res/xml/hextrail_widget_info.xml`.
   - Add `<string name="hextrail_widget_description">Read-only status summary for local coding agents</string>` to `android/app/src/main/res/values/strings.xml`.
4. **Register receiver & deep link scheme in `AndroidManifest.xml`:**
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
5. **Mirror paired config from the main app:**
   - On pair success: write `hextrail.widget.tsUrl`, `hextrail.widget.lanUrl`, `hextrail.widget.hostName`, `hextrail.widget.spkiFp`, and `hextrail.widget.authFailed = false` into `SharedPreferences("hextrail_widget_prefs", MODE_PRIVATE)`.
   - Write `widgetToken` ONLY via `KeystoreWidgetTokenStore(context).writeToken(widgetToken)` (Android Keystore AES-256-GCM). Never store `widgetToken` in plain `SharedPreferences`.
   - Trigger `HextrailWidgetRefreshWorker.enqueueImmediate(context)`.
   - On revoke or sign-out: call `SummaryRepository(context).clearAll()` and `HextrailGlanceWidget().updateAll(context)`.

## Refresh & Lock-Screen Rules

- Baseline polling runs every **15 minutes** via `WorkManager` (`PeriodicWorkRequest` + `NetworkType.CONNECTED`) with a 30-minute `updatePeriodMillis` OS fallback.
- Sends `If-None-Match` on every request so unchanged hosts return `304 Not Modified` with an empty body.
- Zero code snippets, file paths, or raw commands are ever displayed on the widget surface.
