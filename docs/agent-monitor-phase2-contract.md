# Agent Monitor — Phase 2 Contract (pinned)

Companion to `docs/agent-monitor-design.md` (§3 pairing, §4 approval flow, §6 API, §8 threat model)
and Phase 1 contract `docs/agent-monitor-phase1-contract.md`.

Phase 2 scope (server/daemon side of Pairing & Mobile MVP):
1. TLS 1.3 transport + self-signed host identity + **SPKI pinning** from QR.
2. **QR pairing**: 256-bit single-use `pairToken` (60 s TTL), QR `t3pair://v1?...`,
   4-digit SAS confirmation on the host, atomic consume, revoke previous device,
   issue bearer + widget tokens.
3. **Device-key DPoP-style request signing** (Ed25519 JWK bound to device row) on
   HTTP device endpoints and WS `/ws`.
4. Transport hardening: strict `Host` allowlist, reject any `Origin` header, no CORS,
   admin endpoints restricted to loopback peers, instant revoke closes live sockets.
5. CLI: `agentd pair` (render QR + prompt SAS confirm), `agentd start` TLS flags.

Out of scope this phase: mobile app UI, WidgetKit/Glance, Tailscale LocalAPI whois,
5-attempt lockout (in-memory rate limit is enough), push worker.

## Workstream ownership (disjoint paths)

| Path | Owner | Deliverable |
| :--- | :--- | :--- |
| `packages/crypto/` | Agent A (Neon) | Pinned crypto API hardened + tests |
| `packages/protocol/` | Agent A (Neon) | Add Phase 2 schemas/types/guards (existing exports unchanged!) |
| `apps/daemon/` | Agent B (Hydrogen) | TLS server, pairing manager + endpoints, DPoP middleware, hardening, CLI `pair`, tests |

Only touch your owned paths. Do not edit root configs, `pnpm-lock.yaml`, or the other
agent's paths. Never push. Commit conventional commits on your worktree branch.

## Pinned API — `@hextrail/crypto` (`packages/crypto/src/index.ts`)

Exported names/signatures already exist in the skeleton and MUST stay compatible:

- `hashPairToken(token): string` — sha256 hex.
- `generatePairToken(): { token, tokenHash }` — 256-bit base64url.
- `generateSasCode(): string` — 4 digits (`0000`–`9999`).
- `buildPairingQrUrl({ tailscaleUrl, lanUrl?, spkiFingerprint, pairToken }): string`
  → `t3pair://v1?ts=<https-url>&lan=<https-url>&fp=sha256:<b64url>&tok=<token>`.
- `parsePairingQrUrl(qr): { ts, lan, fp, tok }` — throws on malformed/insecure input.
- `computeSpkiFingerprint(certPemOrDer): string` — `sha256:<base64url(sha256(SPKI DER))>`.
- `verifySpkiFingerprint(certPemOrDer, expected): boolean` — constant-time compare.
- `normalizePublicJwk(jwkOrJson): JsonWebKey` — only OKP/Ed25519 `{kty,crv,x}`.
- `importPublicJwk(jwkOrJson): KeyObject`.
- `generateDeviceKeyPair(): { publicJwk, privateJwk }`.
- `signDpopProof({ privateJwk, publicJwk, htm, htu, accessToken, iat?, jti? }): string`
  compact JWS: header `{typ:'dpop+jwt', alg:'EdDSA', jwk}`; payload
  `{jti, htm(uppercase), htu(pathname only), iat(ms epoch), ath(base64url(sha256(accessToken)))}`.
- `createDpopReplayCache(nowFn?): { checkAndRemember(jti, expiresAt): boolean }`.
- `verifyDpopProof({ proof, publicJwk, htm, htu, accessToken, now?, maxSkewMs?, replayCache? })`
  → `{ok:true,jti,iat} | {ok:false,reason}`. Must check: JWS shape, typ/alg, header jwk
  equals stored key, Ed25519 signature, htm/htu/ath match, iat within ±60 s default,
  jti replay when cache supplied, reject tampered/oversized inputs, never throw.

Agent A: keep everything above, harden edge cases (base64url canonicalization, weird
JSON, huge strings, timing-safe comparisons), add vitest suite covering pairing, QR
rejection matrix, SPKI pinning (generate a real self-signed cert in tests using the
`selfsigned` devDependency), DPoP valid/mismatch/replay/expiry/tamper.

Agent A protocol additions (additive only; keep Phase 1 exports identical):
- Schemas/types for pair exchange: `pairExchangeRequestSchema` `{pairToken, deviceName
  (1..64), devicePubKey (JWK object)}`, `pairExchangePendingSchema` `{requestId, sasCode,
  expiresAt}`, `pairPollResponseSchema` (pending/approved/rejected/expired), plus
  `t3PairPayloadSchema` for `{ts, lan?, fp, tok}`. Export from `src/index.ts`.
- Tests for the new schemas.

## Pinned daemon behavior — Agent B (`apps/daemon/`)

Dependencies already added to `apps/daemon/package.json`: `@hextrail/crypto` (workspace),
`selfsigned`, `qrcode-terminal`, dev `@types/qrcode-terminal`. Build `@hextrail/crypto`
and keep existing Phase 1 exports/behavior/tests green: `DaemonServer` stays plain HTTP
when no `tls` option is passed (all Phase 1 tests must keep passing unchanged except
`Host`/`Origin` hardening additions, which are compatible).

### 1. TLS identity (`src/tls.ts`)

- `loadOrCreateTlsIdentity(dir: string, opts?: { hosts?: string[] }): Promise<{ cert: string; key: string; spkiFingerprint: string }>`
  or sync equivalent — persists `cert.pem` + `key.pem` in `dir` (default
  `<dbDir>/tls` or `~/.hextrail/tls`). Self-signed cert (use `selfsigned`), SANs include
  `localhost`, `127.0.0.1`, `::1`, `os.hostname()`, plus any extra hosts passed.
- `DaemonServerOptions.tls?: { cert: string; key: string } | { dir: string; hosts?: string[] }`.
  When present, serve HTTPS/WSS (`https.createServer`, `minVersion: 'TLSv1.3'`).
  Expose `server.certPem()` and `server.spkiFingerprint()` (or equivalent getters) so
  CLI/tests can print/verify the fp. `start()` return type stays `{host, port}`.

### 2. Host / Origin hardening (all HTTP + WS upgrade paths)

- Reject any request carrying an `Origin` header → HTTP 403; WS upgrade destroyed/403.
- `Host` header must match allowlist: bind host, `localhost`, `127.0.0.1`, `::1`
  (with optional `:port`), plus `DaemonServerOptions.allowedHosts?: string[]`.
  Reject unknown Host → 403/421. Never allow `0.0.0.0`.
- No `Access-Control-Allow-*` headers, no cookies.
- Admin endpoints (`/api/admin/*`) require the peer socket address to be loopback
  (`127.0.0.1`/`::1`/`::ffff:127.0.0.1`), otherwise 403 even when bound externally.

### 3. Pairing state & endpoints

Store additions (`store.ts`): `createPairingToken({tokenHash, sasCode, expiresAt})`,
`consumePairingToken(tokenHash, now)` — atomic `UPDATE ... WHERE consumed_at IS NULL AND
expires_at > ?`, returns `{sasCode, expiresAt} | null`; `revokeAllActiveDevices(exceptId?)`
returning revoked IDs; `isDeviceActive(id)`. `addDevice` already accepts `publicKeyJwk`
and issues full + widget tokens — reuse it (pass JWK JSON string); ensure only one pair
of tokens is returned to caller.

Shape of pairing endpoints (JSON; all errors `{error: ERROR_CODES.*, message}`):

- `POST /api/admin/pair/start` (loopback only, optional body `{tailscaleUrl?, lanUrl?}`):
  creates a pair token (TTL 60 s), stores hash + SAS, returns `201`:
  `{ pairingId, qrUrl, sasCode, expiresAt, fingerprint }`
  where `qrUrl = buildPairingQrUrl({tailscaleUrl, lanUrl?, spkiFingerprint, pairToken})`.
  Defaults: tailscaleUrl/lanUrl fall back to `https://<bind-host-or-127.0.0.1>:<port>`.
  Requires TLS server (plain server returns 400/409 `{error:'bad_request'}`).
- `POST /api/pair/exchange` (device-facing, TLS): body `{pairToken, deviceName,
  devicePubKey}`. Behaviors:
  - invalid/expired/consumed token → `401 unauthorized` (no detail leak).
  - missing/bad deviceName or invalid Ed25519 JWK → `400 bad_request`.
  - rate limit: >5 failures per IP per 5 min → `429 rate_limited`.
  - atomic consume; creates ONE pending pairing request (second while one pending →
    `409 conflict`), returns `202` `{requestId, sasCode, expiresAt}`.
- `GET /api/pair/requests/:requestId` (device-facing, TLS): requires header
  `X-Pair-Token: <pairToken>` matching that request.
  - while pending → `202 {status:'pending'}`.
  - approved (once) → `200 {status:'approved', deviceId, bearerToken, widgetToken, hostName}`
    (tokens cleared from memory after first read).
  - rejected → `403 {status:'rejected'}`; expired → `408 {status:'expired'}`.
- `GET /api/admin/pair/pending` (loopback only): `{pending: [{requestId, deviceName,
  sasCode, createdAt, expiresAt}]}`.
- `POST /api/admin/pair/confirm` (loopback only): `{requestId, approve: boolean}` →
  `200 {resolved: true, status: 'approved'|'rejected'}`. On approve, in ONE store
  transaction: revoke all other active devices, add new device with publicKeyJwk,
  return tokens; close WS connections of revoked devices. On reject: mark rejected,
  no device created. Unknown/expired request → 404/408.
- Pending request TTL: expire at the pairing token's `expiresAt`; auto-resolve expired
  requests (poll returns 408; pending list drops them).
- Instant revoke: existing device endpoints re-check `isDeviceActive` on each WS frame
  and heartbeat sweep, closing revoked sockets with 1008. Also close sockets on
  approval-triggered revoke.
- Native widget token split: because WidgetKit/Glance clients are bearer-only,
  approval also creates a keyless `widgetOnly` companion device linked via
  `devices.parent_device_id` and returns that companion's widget-scoped token; the
  phone's full bearer stays on the Ed25519-keyed device and requires DPoP. Revoking
  the phone cascades to the companion, and re-pairing revokes both.

### 4. Device-key DPoP enforcement (`src/dpop.ts`)

- For any authenticated request whose device row has a non-empty public key JWK
  (`public_key_jwk` parses as Ed25519 OKP; legacy `devices add` rows store `'{}'` and
  stay bearer-only for dev), require header `DPoP: <compact jws>`:
  - HTTP `/api/summary`, `/api/threads` (GET/POST): `htm` = method, `htu` = pathname
    (`/api/summary`, `/api/threads`), `accessToken` = raw bearer token.
  - WS `/ws` upgrade: `htm` = `GET`, `htu` = `/ws`, `accessToken` = raw bearer token.
    Missing/invalid → reject upgrade with 401, or close 1008 if already upgraded.
- Verify with `verifyDpopProof` using one daemon-wide replay cache. Fail closed → 401
  `unauthorized` / WS 1008.
- Widget-scoped token (`scope: 'widget'`) stays restricted to `GET /api/summary`; DPoP
  still required when the device has a key.

### 5. CLI (`src/cli.ts`)

- `agentd start`: add flags `--tls` (default **on** for `start` unless `--no-tls`? Keep
  Phase 1 CLI tests green: they start non-loopback and expect refusal before TLS setup;
  decide default so plain-loopback tests unaffected), `--tls-dir <dir>`, `--host`,
  `--port`, `--workspace`, `--unsafe-bind`. Print the SPKI fingerprint + TLS status on
  start. If TLS enabled, `pair` requires it.
- `agentd pair [--url https://127.0.0.1:8443] [--tls-dir <dir>] [--yes]`: talks to the
  running daemon's loopback admin API over HTTPS pinned to the local TLS cert
  (`ca: certPem` / `checkServerIdentity` verify fp), calls `POST /api/admin/pair/start`,
  renders QR with `qrcode-terminal` (small) + prints QR URL/expiry, polls
  `/api/admin/pair/pending` (e.g. 500 ms), on pending prints
  `Pair <deviceName>? Code: <sasCode> [y/N]`, reads confirm (or auto-approves with
  `--yes` for tests), calls confirm, prints result. Ctrl-C/`n` → reject.
- `agentd start --allowed-host <host[:port]>` (repeatable) extends the Host allowlist, and
  `--tls-cert <pem>` + `--tls-key <pem>` replace the generated identity. `agentd pair
  --tls-cert <pem>` pins that certificate by SPKI without a hostname check (loopback only).
- Update `agentd --help` text.

### 6. Tests (vitest, temp dirs, ephemeral ports, never non-loopback bind)

Add (keep Phase 1 tests green):
- `tls.test.ts`: identity generation/persistence, TLS 1.3 handshake with HTTPS/WSS,
  client pinning via `computeSpkiFingerprint` accepts correct fp / rejects wrong fp.
- `pairing.test.ts`: full e2e over real HTTPS: admin start → parse QR →
  exchange → 202 with SAS → admin pending shows same SAS → confirm approve → poll
  returns tokens once → old device revoked (old token 401, its WS closed) → new device
  works with DPoP. Reject flow, expired token (inject clock/short TTL), consumed token
  reuse 401, second pending 409, bad JWK 400, >5 failures 429, admin endpoint from
  non-loopback rejected (can simulate with req socket? at least test loopback guard
  helper + Host/Origin rejection).
- `dpop.test.ts`: paired device (with key) — missing DPoP 401, wrong path 401, replay
  401, wrong bearer binding 401, valid proof 200; legacy device (`devices add`, no key)
  still works bearer-only; WS upgrade without DPoP 1008, with valid DPoP connects.
- `hardening.test.ts`: `Origin` header rejected 403 on HTTP and WS; bad `Host` rejected;
  no CORS headers; admin rejected from non-loopback (helper-level).
- CLI: help lists pair; `agentd pair` against an in-process TLS server with `--yes`
  completes pairing end-to-end (or PairingManager-level if CLI prompt is hard to drive).

## Definition of done

- `pnpm --filter @hextrail/crypto typecheck && test`, `pnpm --filter @hextrail/protocol
  typecheck && test`, `pnpm --filter @hextrail/daemon typecheck && test` all green;
  builds (`tsc -p tsconfig.build.json`) green.
- No edits outside owned paths; nothing pushed; commits are conventional and grouped.
