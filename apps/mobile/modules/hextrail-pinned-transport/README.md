# `hextrail-pinned-transport` (Local Expo Module)

SPKI-pinned HTTPS and WSS from the app to its paired `agentd` host. `agentd` serves a
self-signed certificate by default, so system certificate validation rejects it. This module
instead trusts exactly one server key: the `sha256:<base64url>` fingerprint from the pairing
QR code.

JS code uses it through [`src/lib/pinned-transport.ts`](../../src/lib/pinned-transport.ts),
which falls back to the platform `fetch` / `WebSocket` (with system validation) when the
module is absent, for example in Expo Go.

## Behavior

- Each request and socket names its own fingerprint. Trust for all other app traffic is unchanged.
- A different server key fails the TLS handshake, before any header or token is sent.
- The certificate must be within its validity dates. Its hostname is not checked, because the
  pin already identifies the host key.
- Redirects are not followed, and no cookies are stored.
- No `Origin` header is sent. React Native's own `WebSocket` always adds one, and `agentd`
  rejects any request that has it.

## Checking the iOS transport without Xcode

`ios/PinnedTransport.swift` depends only on Foundation, CryptoKit and Security, so
`swiftc -typecheck ios/PinnedTransport.swift` works on macOS with the Command Line Tools.
`ios/HextrailPinnedTransportModule.swift` needs an Xcode build with Expo.
Still to verify on an iOS device: that App Transport Security accepts the pinned self-signed
certificate for LAN and Tailscale addresses.
