/**
 * Runtime globals that Hermes does not provide. Import this before any other app module.
 *
 * `@noble/curves` needs `crypto.getRandomValues` for device keys and DPoP nonces, and
 * throws without it. `expo-crypto` backs it with the platform's secure random source.
 */
import { getRandomValues } from 'expo-crypto';

if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...globalThis.crypto, getRandomValues },
  });
}
