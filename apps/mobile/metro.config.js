// Expo SDK 58 Metro config: map TypeScript NodeNext-style `.js` imports to
// the matching `.ts`/`.tsx` sources (the mobile package uses `.js` specifiers
// so NodeNext typechecking and Vitest stay consistent).
const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    (moduleName.startsWith('./') || moduleName.startsWith('../')) &&
    moduleName.endsWith('.js')
  ) {
    const base = moduleName.slice(0, -3);
    const originDir = path.dirname(context.originModulePath);
    for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
      const candidate = path.resolve(originDir, `${base}${ext}`);
      if (fs.existsSync(candidate)) {
        return context.resolveRequest(context, `${base}${ext}`, platform);
      }
    }
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
