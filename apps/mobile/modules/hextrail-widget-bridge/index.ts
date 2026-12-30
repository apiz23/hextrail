import { requireNativeModule } from 'expo';

/**
 * Native bridge contract exposed by `HextrailWidgetBridge` on iOS and Android.
 *
 * The mobile app wrapper in `apps/mobile/src/lib/` resolves this module via
 * `requireNativeModule('HextrailWidgetBridge')` from `'expo'`.
 */
export interface HextrailWidgetBridgeModule {
  syncWidgetConfig(
    tsUrl: string,
    lanUrl: string | null,
    hostName: string,
    spkiFp: string,
    widgetToken: string,
  ): Promise<void>;
  clearWidgetConfig(): Promise<void>;
  reloadWidgets(): Promise<void>;
}

export const HEXTRAIL_WIDGET_BRIDGE_MODULE_NAME = 'HextrailWidgetBridge';

export function getHextrailWidgetBridge(): HextrailWidgetBridgeModule {
  return requireNativeModule<HextrailWidgetBridgeModule>(HEXTRAIL_WIDGET_BRIDGE_MODULE_NAME);
}
