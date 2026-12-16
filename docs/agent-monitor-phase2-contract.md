# Agent Monitor — Phase 2 Contract (pinned)

Companion to `docs/agent-monitor-design.md` and `docs/agent-monitor-phase1-contract.md`.
Phase 1 is complete and green; Phase 2 builds directly on its public API without breaking it.

## Scope — Phase 2 (Pairing & Mobile MVP)

TLS transport with out-of-band SPKI pinning, QR + 4-digit SAS pairing with single-device
revocation, DPoP-style device-key request signing, instant revoke close-out, and the
Expo/React Native companion MVP (pairing, threads list, live stream, diff, biometric
approve/reject, settings/re-pair).

Phase 3 (`status:read` widget token + `GET /api/summary`) already exists from Phase 1 and
is preserved. Phase 4 (push worker) is out of scope.

## Workstream ownership (disjoint paths)

| Path | Owner | Deliverable |
| :--- | :--- | :--- |
| `packages/crypto/` | Agent A (Crypto) | Pairing tokens/SAS/QR payload, SPKI fingerprint, DPoP-style ECDSA P-256 signing/verification, self-signed TLS material + tests |
| `apps/daemon/` | Agent B (Daemon) | TLS server, pairing HTTP endpoints + store migrations, CLI `tls`/`pair`, DPoP verification, revocation polling, tests |
| `apps/mobile/` | Agent C (Mobile) | Expo/React Native MVP: pairing flow, threads list, thread detail stream/diff + biometric approval, settings; pure-TS client logic + tests |

`packages/protocol/` Phase 2 DTO types/schemas are already added by the orchestrator:
`DevicePublicKey`, `PairExchangeRequest`, `PairExchangeResponse`, `PairPollRequest`,
`PairPollResponse` and their `*Schema`, `is*`, `parse*` exports. Do not rename them.
Nobody edits files outside their owned path. Root lockfile/CI/scripts are integrated by
the orchestrator after merge.

## Shared conventions

- ESM (`"type": "module"`), TypeScript `^5.9.3`, `strict`, `NodeNext`,
  `noUncheckedIndexedAccess`, `verbatimModuleSyntax`.
- Tests: `vitest ^5`, `test` script → `vitest run`; `typecheck` → `tsc --noEmit -p tsconfig.json`.
- `packages/crypto` may use Node built-ins only (`node:crypto`, `node:tls` for tests);
  no new runtime deps. `apps/daemon` keeps existing runtime deps (`ws`, workspace
  packages) plus `@hextrail/crypto` (`workspace:*`). `apps/mobile` uses Expo/RN deps
  already declared in its `package.json`, plus `@hextrail/protocol` and `@noble/curves`.
- Every outbound WS/summary/HTTP pairing token remains redacted / fail-closed.

## Pinned public API — `@hextrail/crypto`

Main entry `packages/crypto/src/index.ts`:

```ts
import type { DevicePublicKey } from '@hextrail/protocol';

export interface PairingPayload {
  tsUrl: string;      // https://...
  lanUrl?: string;    // https://...
  spkiFp: string;     // "sha256:<64 lowercase hex>"
  pairToken: string;  // base64url, no padding
}

export function generatePairToken(): string;   // 32 random bytes, base64url no padding
export function hashPairToken(token: string): string; // sha256 hex
export function generateSasCode(): string;     // 4 decimal digits, zero-padded ("0000"-"9999")
export function generatePollSecret(): string;  // 32 random bytes, base64url no padding
export function encodePairingPayload(payload: PairingPayload): string;
export function parsePairingPayload(uri: string): PairingPayload; // throws Error on invalid

export function computeSpkiFingerprint(certPem: string): string; // "sha256:<hex>" of DER SubjectPublicKeyInfo
export function verifySpkiFingerprint(certPem: string, expected: string): boolean;

export function generateDeviceKeyPair(): {
  publicKey: DevicePublicKey;   // { kty:'EC', crv:'P-256', x, y } base64url
  privateKeyJwk: JsonWebKey;    // includes d
};

export interface CanonicalRequestInput {
  method: string;       // uppercased when canonicalized
  path: string;         // path + query, e.g. "/ws" or "/api/threads?x=1"
  timestampMs: number;
  nonce: string;
  body?: string | Uint8Array;
}
export function canonicalRequestString(input: CanonicalRequestInput): string;
export function signRequest(input: CanonicalRequestInput & { privateKeyJwk: JsonWebKey }): string;
export function verifyRequestSignature(
  input: CanonicalRequestInput & { signature: string; publicKey: DevicePublicKey | JsonWebKey },
): boolean;

export function buildDpopHeader(input: {
  deviceId: string;
  timestampMs: number;
  nonce: string;
  signature: string;
}): string; // "v1.<deviceId>.<timestampMs>.<nonce>.<signature>"
export function parseDpopHeader(header: string): {
  version: 'v1';
  deviceId: string;
  timestampMs: number;
  nonce: string;
  signature: string;
} | null;

export function generateTlsMaterial(input: {
  commonName: string;
  dnsNames?: string[];
  ipAddresses?: string[];
  validDays?: number;
}): { certPem: string; keyPem: string; spkiFp: string };
```

### Canonical request + signature format (must interoperate with mobile)

`canonicalRequestString` is exactly these 5 lines joined by `"\n"` (no trailing newline):

```
<METHOD uppercase>
<path>
<timestampMs decimal>
<nonce>
<sha256 hex of body bytes (utf8 for string; empty body = sha256 of empty bytes)>
```

Signature: ECDSA over P-256 with SHA-256, output **raw IEEE P1363 `r||s` (64 bytes)**,
base64url without padding. Verification MUST use the same encoding. Mobile uses
`@noble/curves` P-256 `sign`/`verify` with `lowS: false` (or normalizes) and the same
canonical string — any valid P-256 ECDSA signature over the canonical bytes verifies.

QR payload URI: `t3pair://v1?ts=<https url>&lan=<optional https url>&fp=sha256:<hex>&tok=<pairToken>`
(URL-encode params with standard URLSearchParams). `parsePairingPayload` validates scheme
`t3pair`, host `v1`, `ts` is `https:` URL, `lan` if present is `https:` URL, `fp` matches
`/^sha256:[0-9a-f]{64}$/`, `tok` non-empty. Reject anything else by throwing.

`generateTlsMaterial` must work without external network. Prefer pure Node DER X.509
construction (no `openssl` subprocess dependency, so Windows works) producing a valid
self-signed ECDSA P-256 cert with subject CN, SAN DNS/IP entries, validity window, and
`spkiFp` equal to `computeSpkiFingerprint(certPem)`. It must parse with Node's
`X509Certificate` and be accepted by `tls.createSecureContext`.

## Daemon behavior — `apps/daemon/`

### Server options (additive)

`DaemonServerOptions` adds optional:
- `tls?: { certPem: string; keyPem: string }` — when present use `node:https` for HTTP and
  `wss://` upgrades instead of plain HTTP.
- `allowedHosts?: string[]` — additional allowed Host header hostnames/IPs.
- `pairingTokenTtlMs?: number` (default 60_000), `pairingSessionTtlMs?: number` (default 300_000)
- `dpopSkewMs?: number` (default 60_000), `dpopNonceTtlMs?: number` (default 120_000)
- `revocationPollIntervalMs?: number` (default 1_000)
- `pairingFailureLimit?: number` (default 5), `pairingFailureWindowMs?: number` (default 300_000)

`start()` keeps returning `{ host, port }` (extra fields allowed additively).
Preserve Phase 1 loopback/unsafe-bind behavior and all existing tests.

### Transport hardening

- Strict `Host` header allowlist on every HTTP request and WS upgrade: allow
  `localhost`, `127.0.0.1`, `::1`, `[::1]`, configured `host`, configured `hostName`,
  `${hostName}.local`, bind IP, plus `allowedHosts`; Host may include `:port`. Unknown or
  missing Host → HTTP 403 / destroy upgrade. Tailscale IPs (`100.64.0.0/10`) and RFC1918
  addresses are allowed by `allowedHosts`/bind config; still refuse non-loopback binds
  without `--unsafe-bind`.
- Reject **any** request with an `Origin` header (HTTP 403, upgrade destroy) — no CORS.

### Pairing flow

Additive migration `user_version = 2` creates `pairing_sessions` (keep existing schema
tables intact). Pairing tokens use existing `pairing_tokens` table.

1. `POST /api/pair/exchange` (unauthenticated, Host/Origin checked, JSON <= 64KB)
   - body `PairExchangeRequest`; validate shape with protocol schema + `devicePubKey` EC P-256.
   - invalid/unknown/expired/consumed pair token → `401 { error:'unauthorized' }`.
   - 5 failed attempts per IP within window → `429 { error:'rate_limited' }` (lockout).
   - atomically consume token + create pending session (`pairingId`, `pollToken`,
     4-digit SAS code, `expiresAt = now + pairingSessionTtlMs`, device name + pubkey).
   - success `202` + `PairExchangeResponse`.
   - pending pairing should be visible to CLI (`agentd pair pending`) and log line with
     pairingId + SAS for the host operator to confirm.
2. `POST /api/pair/poll` (unauthenticated, Host/Origin checked)
   - body `PairPollRequest`; wrong pairingId/pollToken → `401`.
   - returns `200 PairPollResponse`: `pending`, `rejected`, `expired`, or `paired`.
   - On first poll after host approval: atomically mark session `paired`, revoke ALL
     previously active devices (single-device model), create a new full device with the
     paired public key, and return `{ status:'paired', deviceId, bearerToken, widgetToken,
     hostName }`. Tokens are returned exactly once; later polls return `expired`.
   - expired sessions return `expired` and are marked expired.
3. Host confirmation is local CLI only:
   - `agentd pair [--db <path>] [--url <https://ts-url>] [--lan <https://lan-url>] [--ttl <seconds>]
     [--cert <path> | --fp sha256:<hex>]`
     Default cert path `~/.hextrail/tls/cert.pem`; requires TLS fingerprint (or `--fp`),
     stores hashed token with 60s default TTL, prints the `t3pair://v1?...` QR payload,
     token expiry, and host fingerprint. Never prints full token after creation help? (token
     is necessarily in QR payload).
   - `agentd pair pending [--db <path>]` lists pending sessions (`id`, SAS, deviceName, expiry).
   - `agentd pair approve <pairingId> [--db <path>]` marks approved.
   - `agentd pair reject <pairingId> [--db <path>]` marks rejected.
   - `agentd tls init [--dir <path>] [--san-dns <list>] [--san-ip <list>]` generates
     `cert.pem` + `key.pem` (0600) via `@hextrail/crypto` and prints `spkiFp`.
   - `agentd start` gains `--tls [--tls-cert <path> --tls-key <path>]` (defaults under
     `~/.hextrail/tls/`); without TLS flags keeps Phase 1 plain HTTP behavior. Print
     `https://` + fingerprint when TLS enabled.

### Device-key (DPoP) verification

- Paired devices have a real `public_key_jwk`; legacy Phase 1 CLI-added devices have
  `public_key_jwk === '{}'` and remain bearer-only for backwards compatibility.
- For any request/upgrade authenticated as a **full-scope** device with a real key:
  require header `DPoP: v1.<deviceId>.<timestampMs>.<nonce>.<signature>` where `deviceId`
  matches the bearer device, `|now - timestampMs| <= dpopSkewMs`, nonce unused for that
  device within `dpopNonceTtlMs`, and signature verifies over canonical request
  `(method, pathWithQuery, timestampMs, nonce, rawBodyBytes)` using `@hextrail/crypto`.
  Missing/invalid → HTTP `401` / WS close `1008`. Replay of used nonce → reject.
- Widget token (`GET /api/summary`) stays bearer-only (lock-screen widget cannot sign).
- Apply to WS upgrade `/ws` (path `/ws`, empty body) and full-scope HTTP endpoints.

### Instant revoke

- Server periodically checks connected clients against store active status (default 1s)
  and closes any revoked device's WS with code `1008`; `disconnectDevice` stays.
- Existing Phase 1 `agentd devices add/list/revoke` keep working.

## Mobile MVP — `apps/mobile/`

Expo/React Native TypeScript app (source + config, no native prebuild required) with:

- **Core lib (pure TS, unit-tested with vitest):**
  - Pairing URI parser (`t3pair://v1`) matching crypto contract; rejects non-https /
    malformed fingerprint.
  - Dual-probe helper: Tailscale + LAN URLs concurrently with 1.5s timeout, preferring
    verified endpoint; SPKI fingerprint check helper (compare `sha256:<hex>`).
  - Pairing API client: `POST /api/pair/exchange`, poll `/api/pair/poll` until paired /
    rejected / expired; stores returned tokens + device key.
  - Device key + DPoP header builder: ECDSA P-256 via `@noble/curves`, JWK public key,
    canonical string identical to crypto contract, raw 64-byte signature base64url.
  - WS client controller: hello + cursors, replay_batch/event/ack/ping handling,
    reconnect with backoff; thread state derived with pinned sort order
    `waiting_approval > running > error > idle > ...`; pending approvals extracted from
    events; unified diff lines extracted from event payload `diff` fields; commands
    `send_prompt`, `resolve_approval`, `interrupt_thread`.
  - Token storage wrapper (`expo-secure-store`) with in-memory dev fallback; biometric
    confirm wrapper (`expo-local-authentication`) requiring biometrics for `high` risk
    approvals.
- **Screens (React Native components in `App.tsx` + `src/screens/`):**
  1. Pairing: QR scan placeholder/camera view (`expo-camera`) + manual URI paste fallback,
     shows SAS code and polls until paired.
  2. Threads list: connection status pill (`LAN`, `Tailscale`, `Reconnecting`,
     `Host Asleep`), sorted rows with status + counts, pull-to-refresh/reconnect.
  3. Thread detail: `Stream | Diff (N files)` toggle, event stream, sticky bottom
     Approve / Reject (biometric for high risk) or Interrupt; prompt input.
  4. Settings: host diagnostics (endpoint, TLS fp, latency, WS state), re-pair, revoke
     local device (clears keys/tokens + closes WS; host CLI revoke closes remotely).
- **Tests:** `pnpm --filter @hextrail/mobile test` covers pairing parse/probe logic, DPoP
  canonical/signature compatibility against a locally generated P-256 key, WS state/sort/
  diff/approval logic. Typecheck green (`tsc --noEmit -p tsconfig.json`). No actual native
  build required in CI.

## Definition of done (each agent)

- `pnpm --filter <owned package> typecheck && pnpm --filter <owned package> test` green
  (build `@hextrail/protocol`, `@hextrail/policy`, `@hextrail/crypto` first if needed).
- Existing Phase 1 tests stay green (daemon owner).
- No new runtime deps beyond pinned ones.
- Stay inside owned paths; do not edit root scripts/lockfile/CI/docs.
