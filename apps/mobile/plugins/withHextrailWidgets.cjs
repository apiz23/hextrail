'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  createRunOncePlugin,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withProjectBuildGradle,
  withStringsXml,
} = require('expo/config-plugins');

const PLUGIN_NAME = 'withHextrailWidgets';
const PLUGIN_VERSION = '0.1.0';

const IOS_APP_GROUP_ID = 'group.dev.hextrail.mobile';
const IOS_KEYCHAIN_ACCESS_GROUP = '$(AppIdentifierPrefix)group.dev.hextrail.mobile';
const IOS_URL_NAME = 'dev.hextrail.mobile';
const DEEP_LINK_SCHEME = 't3app';

const ANDROID_WIDGET_PACKAGE = 'dev.hextrail.mobile.widget';
/** One entry per widget in the Android picker. `resource` prefixes its XML and string names. */
const ANDROID_WIDGETS = [
  {
    receiver: 'HextrailWidgetReceiver',
    resource: 'hextrail_widget',
    label: 'Hextrail',
    description: 'Spend, tokens, cache and turns over the last 24 hours',
  },
  {
    receiver: 'TodaySpendWidgetReceiver',
    resource: 'hextrail_spend_widget',
    label: 'Spend today',
    description: 'Cost and tokens over the last 24 hours',
  },
  {
    receiver: 'WeeklyTokensWidgetReceiver',
    resource: 'hextrail_tokens_widget',
    label: 'Tokens, 7 days',
    description: 'Total tokens per day for the last 7 days',
  },
];

const ANDROID_GRADLE_DEPENDENCIES = [
  {
    prefix: 'androidx.glance:glance-appwidget:',
    coordinate: 'androidx.glance:glance-appwidget:1.1.1',
  },
  {
    prefix: 'androidx.work:work-runtime-ktx:',
    coordinate: 'androidx.work:work-runtime-ktx:2.10.0',
  },
];

// Glance widgets are `@Composable`, and Kotlin 2.x needs the Compose compiler
// Gradle plugin to compile them. The classpath entry has no version on purpose:
// the Kotlin Gradle plugin's BOM aligns it with the project's Kotlin version.
const COMPOSE_COMPILER_CLASSPATH = 'org.jetbrains.kotlin:compose-compiler-gradle-plugin';
const COMPOSE_COMPILER_PLUGIN_ID = 'org.jetbrains.kotlin.plugin.compose';

function appendUnique(existing, value) {
  const list = Array.isArray(existing) ? [...existing] : [];
  if (!list.includes(value)) {
    list.push(value);
  }
  return list;
}

function ensureUrlScheme(urlTypes, scheme, urlName) {
  const list = Array.isArray(urlTypes) ? [...urlTypes] : [];
  const hasScheme = list.some(
    (entry) =>
      entry &&
      Array.isArray(entry.CFBundleURLSchemes) &&
      entry.CFBundleURLSchemes.includes(scheme),
  );
  if (hasScheme) {
    return list;
  }

  const matchingNameIndex = list.findIndex((entry) => entry && entry.CFBundleURLName === urlName);
  if (matchingNameIndex >= 0) {
    const existingEntry = list[matchingNameIndex];
    list[matchingNameIndex] = {
      ...existingEntry,
      CFBundleURLSchemes: appendUnique(existingEntry.CFBundleURLSchemes, scheme),
    };
    return list;
  }

  list.push({
    CFBundleURLName: urlName,
    CFBundleURLSchemes: [scheme],
  });
  return list;
}

function ensureGradleDependencies(contents, language) {
  const missing = ANDROID_GRADLE_DEPENDENCIES.filter((dep) => !contents.includes(dep.prefix));
  if (missing.length === 0) {
    return contents;
  }

  const lines = missing.map((dep) =>
    language === 'kt'
      ? `    implementation("${dep.coordinate}")`
      : `    implementation "${dep.coordinate}"`,
  );
  const blockMatch = contents.match(/dependencies\s*\{/);
  if (blockMatch && typeof blockMatch.index === 'number') {
    const insertAt = blockMatch.index + blockMatch[0].length;
    return `${contents.slice(0, insertAt)}\n${lines.join('\n')}${contents.slice(insertAt)}`;
  }

  const suffix = contents.endsWith('\n') ? '' : '\n';
  return `${contents}${suffix}\ndependencies {\n${lines.join('\n')}\n}\n`;
}

function insertAfter(contents, pattern, line, description) {
  const match = contents.match(pattern);
  if (!match || typeof match.index !== 'number') {
    throw new Error(`${PLUGIN_NAME}: could not find ${description} to enable the Compose compiler`);
  }
  const insertAt = match.index + match[0].length;
  return `${contents.slice(0, insertAt)}\n${line}${contents.slice(insertAt)}`;
}

function ensureComposeClasspath(contents) {
  if (contents.includes(COMPOSE_COMPILER_CLASSPATH)) {
    return contents;
  }
  return insertAfter(
    contents,
    /^[ \t]*classpath\(.*org\.jetbrains\.kotlin:kotlin-gradle-plugin.*$/m,
    `    classpath('${COMPOSE_COMPILER_CLASSPATH}')`,
    'the kotlin-gradle-plugin classpath in android/build.gradle',
  );
}

function ensureComposePlugin(contents) {
  if (contents.includes(COMPOSE_COMPILER_PLUGIN_ID)) {
    return contents;
  }
  return insertAfter(
    contents,
    /^apply plugin: ["']org\.jetbrains\.kotlin\.android["'].*$/m,
    `apply plugin: "${COMPOSE_COMPILER_PLUGIN_ID}"`,
    'the Kotlin Android plugin in android/app/build.gradle',
  );
}

function copyMatchingFiles(srcDir, destDir, predicate) {
  if (!fs.existsSync(srcDir)) {
    return;
  }
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && predicate(entry.name));
  if (files.length === 0) {
    return;
  }
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of files) {
    fs.copyFileSync(path.join(srcDir, file.name), path.join(destDir, file.name));
  }
}

function withHextrailIosEntitlements(config) {
  return withEntitlementsPlist(config, (mod) => {
    mod.modResults['com.apple.security.application-groups'] = appendUnique(
      mod.modResults['com.apple.security.application-groups'],
      IOS_APP_GROUP_ID,
    );
    mod.modResults['keychain-access-groups'] = appendUnique(
      mod.modResults['keychain-access-groups'],
      IOS_KEYCHAIN_ACCESS_GROUP,
    );
    return mod;
  });
}

function withHextrailIosInfoPlist(config) {
  return withInfoPlist(config, (mod) => {
    mod.modResults.HextrailWidgetKeychainAccessGroup = IOS_KEYCHAIN_ACCESS_GROUP;
    mod.modResults.NSSupportsLiveActivities = true;
    mod.modResults.CFBundleURLTypes = ensureUrlScheme(
      mod.modResults.CFBundleURLTypes,
      DEEP_LINK_SCHEME,
      IOS_URL_NAME,
    );
    return mod;
  });
}

function withHextrailIosWidgetFiles(config) {
  return withDangerousMod(config, [
    'ios',
    async (mod) => {
      const iosRoot = mod.modRequest.platformProjectRoot;
      if (!iosRoot || !fs.existsSync(iosRoot)) {
        return mod;
      }

      const widgetSrcDir = path.join(mod.modRequest.projectRoot, 'widgets', 'ios', 'HextrailWidget');
      const widgetDestDir = path.join(iosRoot, 'HextrailWidget');
      copyMatchingFiles(widgetSrcDir, widgetDestDir, (name) => name.endsWith('.swift'));

      const liveActivitySrcDir = path.join(
        mod.modRequest.projectRoot,
        'widgets',
        'ios',
        'HextrailLiveActivity',
      );
      const liveActivityDestDir = path.join(iosRoot, 'HextrailLiveActivity');
      copyMatchingFiles(liveActivitySrcDir, liveActivityDestDir, (name) => name.endsWith('.swift'));

      return mod;
    },
  ]);
}

function buildReceiverEntry(widget) {
  return {
    $: {
      'android:name': `${ANDROID_WIDGET_PACKAGE}.${widget.receiver}`,
      'android:exported': 'true',
      'android:label': `@string/${widget.resource}_label`,
    },
    'intent-filter': [
      { action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }] },
    ],
    'meta-data': [
      {
        $: {
          'android:name': 'android.appwidget.provider',
          'android:resource': `@xml/${widget.resource}_info`,
        },
      },
    ],
  };
}

function widgetStringItems() {
  return ANDROID_WIDGETS.flatMap((widget) => [
    { $: { name: `${widget.resource}_label` }, _: widget.label },
    { $: { name: `${widget.resource}_description` }, _: widget.description },
  ]);
}

function withHextrailAndroidManifest(config) {
  return withAndroidManifest(config, (mod) => {
    const mainApplication = AndroidConfig.Manifest.getMainApplication(mod.modResults);
    if (!mainApplication) {
      return mod;
    }

    if (!Array.isArray(mainApplication.receiver)) {
      mainApplication.receiver = [];
    }

    for (const widget of ANDROID_WIDGETS) {
      const receiverEntry = buildReceiverEntry(widget);
      const name = receiverEntry.$['android:name'];
      const existingIndex = mainApplication.receiver.findIndex(
        (item) => item?.$?.['android:name'] === name,
      );
      if (existingIndex >= 0) {
        mainApplication.receiver[existingIndex] = receiverEntry;
      } else {
        mainApplication.receiver.push(receiverEntry);
      }
    }

    return mod;
  });
}

function withHextrailAndroidStrings(config) {
  return withStringsXml(config, (mod) => {
    mod.modResults = AndroidConfig.Strings.setStringItem(widgetStringItems(), mod.modResults);
    return mod;
  });
}

function withHextrailAndroidProjectGradle(config) {
  return withProjectBuildGradle(config, (mod) => {
    mod.modResults.contents = ensureComposeClasspath(mod.modResults.contents);
    return mod;
  });
}

function withHextrailAndroidGradle(config) {
  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults || typeof mod.modResults.contents !== 'string') {
      return mod;
    }
    mod.modResults.contents = ensureComposePlugin(
      ensureGradleDependencies(mod.modResults.contents, mod.modResults.language),
    );
    return mod;
  });
}

function withHextrailAndroidWidgetFiles(config) {
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const androidRoot = mod.modRequest.platformProjectRoot;
      if (!androidRoot || !fs.existsSync(androidRoot)) {
        return mod;
      }

      const projectRoot = mod.modRequest.projectRoot;
      const ktSrcDir = path.join(
        projectRoot,
        'widgets',
        'android',
        'src',
        'main',
        'java',
        'dev',
        'hextrail',
        'mobile',
        'widget',
      );
      const ktDestDir = path.join(
        androidRoot,
        'app',
        'src',
        'main',
        'java',
        'dev',
        'hextrail',
        'mobile',
        'widget',
      );
      copyMatchingFiles(ktSrcDir, ktDestDir, (name) => name.endsWith('.kt'));

      copyMatchingFiles(
        path.join(projectRoot, 'widgets', 'android', 'res', 'xml'),
        path.join(androidRoot, 'app', 'src', 'main', 'res', 'xml'),
        (name) => ANDROID_WIDGETS.some((widget) => name === `${widget.resource}_info.xml`),
      );

      return mod;
    },
  ]);
}

function withHextrailWidgets(config) {
  config = withHextrailIosEntitlements(config);
  config = withHextrailIosInfoPlist(config);
  config = withHextrailIosWidgetFiles(config);
  config = withHextrailAndroidManifest(config);
  config = withHextrailAndroidStrings(config);
  config = withHextrailAndroidProjectGradle(config);
  config = withHextrailAndroidGradle(config);
  config = withHextrailAndroidWidgetFiles(config);
  return config;
}

module.exports = createRunOncePlugin(withHextrailWidgets, PLUGIN_NAME, PLUGIN_VERSION);
module.exports.ensureComposeClasspath = ensureComposeClasspath;
module.exports.ensureComposePlugin = ensureComposePlugin;
module.exports.ANDROID_WIDGETS = ANDROID_WIDGETS;
module.exports.buildReceiverEntry = buildReceiverEntry;
module.exports.widgetStringItems = widgetStringItems;
