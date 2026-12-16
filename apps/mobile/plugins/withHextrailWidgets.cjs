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
  withStringsXml,
} = require('expo/config-plugins');

const PLUGIN_NAME = 'withHextrailWidgets';
const PLUGIN_VERSION = '0.1.0';

const IOS_APP_GROUP_ID = 'group.dev.hextrail.mobile';
const IOS_KEYCHAIN_ACCESS_GROUP = '$(AppIdentifierPrefix)group.dev.hextrail.mobile';
const IOS_URL_NAME = 'dev.hextrail.mobile';
const DEEP_LINK_SCHEME = 't3app';

const ANDROID_WIDGET_RECEIVER = 'dev.hextrail.mobile.widget.HextrailWidgetReceiver';
const ANDROID_WIDGET_LABEL = 'Hextrail';
const ANDROID_WIDGET_DESCRIPTION_KEY = 'hextrail_widget_description';
const ANDROID_WIDGET_DESCRIPTION_VALUE = 'Read-only status summary for local coding agents';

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

function withHextrailAndroidManifest(config) {
  return withAndroidManifest(config, (mod) => {
    const mainApplication = AndroidConfig.Manifest.getMainApplication(mod.modResults);
    if (!mainApplication) {
      return mod;
    }

    if (!Array.isArray(mainApplication.receiver)) {
      mainApplication.receiver = [];
    }

    const receiverEntry = {
      $: {
        'android:name': ANDROID_WIDGET_RECEIVER,
        'android:exported': 'true',
        'android:label': ANDROID_WIDGET_LABEL,
      },
      'intent-filter': [
        {
          action: [
            {
              $: {
                'android:name': 'android.appwidget.action.APPWIDGET_UPDATE',
              },
            },
          ],
        },
      ],
      'meta-data': [
        {
          $: {
            'android:name': 'android.appwidget.provider',
            'android:resource': '@xml/hextrail_widget_info',
          },
        },
      ],
    };

    const existingIndex = mainApplication.receiver.findIndex(
      (item) => item && item.$ && item.$['android:name'] === ANDROID_WIDGET_RECEIVER,
    );
    if (existingIndex >= 0) {
      mainApplication.receiver[existingIndex] = receiverEntry;
    } else {
      mainApplication.receiver.push(receiverEntry);
    }

    return mod;
  });
}

function withHextrailAndroidStrings(config) {
  return withStringsXml(config, (mod) => {
    mod.modResults = AndroidConfig.Strings.setStringItem(
      [
        {
          $: { name: ANDROID_WIDGET_DESCRIPTION_KEY },
          _: ANDROID_WIDGET_DESCRIPTION_VALUE,
        },
      ],
      mod.modResults,
    );
    return mod;
  });
}

function withHextrailAndroidGradle(config) {
  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults || typeof mod.modResults.contents !== 'string') {
      return mod;
    }
    mod.modResults.contents = ensureGradleDependencies(
      mod.modResults.contents,
      mod.modResults.language,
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

      const xmlSrcFile = path.join(
        projectRoot,
        'widgets',
        'android',
        'res',
        'xml',
        'hextrail_widget_info.xml',
      );
      if (fs.existsSync(xmlSrcFile)) {
        const xmlDestDir = path.join(androidRoot, 'app', 'src', 'main', 'res', 'xml');
        fs.mkdirSync(xmlDestDir, { recursive: true });
        fs.copyFileSync(xmlSrcFile, path.join(xmlDestDir, 'hextrail_widget_info.xml'));
      }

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
  config = withHextrailAndroidGradle(config);
  config = withHextrailAndroidWidgetFiles(config);
  return config;
}

module.exports = createRunOncePlugin(withHextrailWidgets, PLUGIN_NAME, PLUGIN_VERSION);
