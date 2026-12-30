import { requireNativeModule } from 'expo';
import type { PinnedTransportNative } from '../../src/lib/pinned-transport.js';

export const HEXTRAIL_PINNED_TRANSPORT_MODULE_NAME = 'HextrailPinnedTransport';

export function getHextrailPinnedTransport(): PinnedTransportNative {
  return requireNativeModule<PinnedTransportNative>(HEXTRAIL_PINNED_TRANSPORT_MODULE_NAME);
}
