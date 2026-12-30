import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  ANDROID_WIDGETS,
  buildReceiverEntry,
  ensureComposeClasspath,
  ensureComposePlugin,
  widgetStringItems,
} = require('./withHextrailWidgets.cjs') as {
  ensureComposeClasspath: (contents: string) => string;
  ensureComposePlugin: (contents: string) => string;
  ANDROID_WIDGETS: Array<{ receiver: string; resource: string }>;
  buildReceiverEntry: (widget: unknown) => { $: Record<string, string> };
  widgetStringItems: () => Array<{ $: { name: string }; _: string }>;
};

const PROJECT_GRADLE = `buildscript {
  dependencies {
    classpath('com.android.tools.build:gradle')
    def kotlinVersion = findProperty('android.kotlinVersion')
    classpath(kotlinVersion ? "org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlinVersion" : 'org.jetbrains.kotlin:kotlin-gradle-plugin')
  }
}
`;

const APP_GRADLE = `apply plugin: "com.android.application"
apply plugin: "org.jetbrains.kotlin.android"
apply plugin: "com.facebook.react"
`;

describe('withHextrailWidgets Compose compiler setup', () => {
  it('adds the Compose compiler classpath after the Kotlin plugin, once', () => {
    const once = ensureComposeClasspath(PROJECT_GRADLE);
    expect(once).toContain(
      ": 'org.jetbrains.kotlin:kotlin-gradle-plugin')\n    classpath('org.jetbrains.kotlin:compose-compiler-gradle-plugin')\n  }",
    );
    expect(ensureComposeClasspath(once)).toBe(once);
  });

  it('applies the Compose compiler plugin after the Kotlin Android plugin, once', () => {
    const once = ensureComposePlugin(APP_GRADLE);
    expect(once).toContain(
      'apply plugin: "org.jetbrains.kotlin.android"\napply plugin: "org.jetbrains.kotlin.plugin.compose"\n',
    );
    expect(ensureComposePlugin(once)).toBe(once);
  });

  it('fails prebuild loudly when the Gradle template no longer matches', () => {
    expect(() => ensureComposeClasspath('buildscript {}')).toThrow(/Compose compiler/);
    expect(() => ensureComposePlugin('android {}')).toThrow(/Compose compiler/);
  });

  it('keeps the committed native project in sync with the plugin output', () => {
    const project = readFileSync(new URL('../android/build.gradle', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
    expect(ensureComposeClasspath(project)).toBe(project);
    expect(ensureComposePlugin(app)).toBe(app);
  });
});

describe('withHextrailWidgets Android widgets', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const SOURCE = 'widgets/android/src/main/java/dev/hextrail/mobile/widget';
  const NATIVE = 'android/app/src/main';

  it('registers every widget with a receiver class, metadata and strings in the native project', () => {
    const manifest = read(`${NATIVE}/AndroidManifest.xml`);
    const strings = read(`${NATIVE}/res/values/strings.xml`);
    const receivers = read(`${SOURCE}/HextrailWidgetReceiver.kt`);

    for (const widget of ANDROID_WIDGETS) {
      expect(manifest).toContain(`android:name="${buildReceiverEntry(widget).$['android:name']}"`);
      expect(manifest).toContain(`android:resource="@xml/${widget.resource}_info"`);
      expect(receivers).toContain(`class ${widget.receiver} : HextrailBaseReceiver()`);
      expect(receivers).toContain(`${widget.receiver}::class.java`);
      const info = `res/xml/${widget.resource}_info.xml`;
      expect(read(`${NATIVE}/${info}`)).toBe(read(`widgets/android/${info}`));
    }
    for (const item of widgetStringItems()) {
      expect(strings).toContain(`<string name="${item.$.name}">${item._}</string>`);
    }
  });

  it('keeps the committed Kotlin sources in sync with the widget sources', () => {
    for (const file of [
      'FocusedWidgets.kt',
      'HextrailGlanceWidget.kt',
      'HextrailWidgetReceiver.kt',
      'HextrailWidgetRefreshWorker.kt',
      'LocalNetwork.kt',
      'SummaryRepository.kt',
      'WidgetState.kt',
    ]) {
      const native = `${NATIVE}/java/dev/hextrail/mobile/widget/${file}`;
      expect(existsSync(new URL(`../${native}`, import.meta.url))).toBe(true);
      expect(read(native)).toBe(read(`${SOURCE}/${file}`));
    }
  });
});
