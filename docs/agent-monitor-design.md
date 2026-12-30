# Local Coding Agent Monitor — Architecture & Design Spec

A T3 Code-inspired, local-first control plane (`agentd`) with a single-device **monitor-only** mobile companion app, QR pairing, and home screen monitoring widgets.

> [!IMPORTANT]
> **Direction update (Monitor-Only Mobile Companion):** Hextrail's phone companion and home screen widgets are now **read-only monitoring surfaces**. Interactive remote approvals and agent control are handled by T3 Code; Hextrail phone does **not** expose `send_prompt`, `resolve_approval` (approve/reject), or `interrupt_thread` controls. The TLS 1.3 + SPKI QR/SAS pairing protocol, `agentd` daemon core, SQLite WAL store, host-local `allow/ask/deny` policy gate, and scoped `status:read` `GET /api/summary` endpoint remain unchanged and valid. See [agent-monitor-phase3-contract.md](./agent-monitor-phase3-contract.md) for the pinned Phase 3 widgets contract.

## 1. Core Principles

1. **Daemon is the single trust anchor.** The phone is a thin, read-only monitor and status viewer (T3 Code handles remote approvals). Code, git repos, provider credentials, and policy rules stay 100% on the user's host machine.
2. **Direct device-to-daemon transport.** No creator-hosted database, no user accounts, no cloud code relay. Connects over Tailscale (recommended) or opt-in LAN.
3. **Fail closed.** Auth failures, unreachable hosts, or local approval timeouts default to deny.
4. **Remote cannot widen privilege.** Policy edits, workspace roots, tool approvals, and new device pairings stay local on the host.

---

## 2. System Architecture

```mermaid
flowchart TB
    subgraph Host["User Host Machine (Mac / Linux / Windows)"]
        UI["Local CLI / Loopback Admin UI\n127.0.0.1 / daemon.sock"]
        Daemon["agentd HTTP + WSS Server\nHTTPS TLS 1.3 + SPKI Pin\nAuth + Policy + Redaction"]
        Sup["Session Supervisor\nProcess Group Isolation (pgid)"]
        DB[("SQLite WAL\nthreads, events,\napprovals, devices")]
        A1["Claude Code\n(stream-json stdio)"]
        A2["Codex CLI\n(JSON-RPC stdio)"]
        A3["OpenCode / Shell\n(ACP / PTY)"]

        UI --> Daemon
        Daemon --> Sup
        Daemon --> DB
        Sup --> DB
        Sup --> A1
        Sup --> A2
        Sup --> A3
    end

    subgraph Net["Private Encrypted Transport"]
        TS["Tailscale WireGuard\n100.64.0.0/10 (Default)"]
        LAN["LAN + mDNS\nRFC1918 (Opt-in)"]
    end

    subgraph Phone["Single Paired Mobile Device (iOS / Android — Monitor-Only)"]
        App["Companion App\nWSS Live Stream + Diff (Read-Only)"]
        Widget["Home Screen Widget\nWidgetKit / Glance\nGET /api/summary (status:read)"]
        KC["Keychain / Keystore\nDevice Key + Bearer + Read Token"]

        App --- KC
        Widget --- KC
    end

    Push["Optional Stateless Push Worker\nCloudflare Worker\n{wake: true} / AEAD only"]

    Daemon <--> TS
    Daemon <--> LAN
    TS <--> App
    LAN <--> App
    TS <--> Widget
    LAN <--> Widget
    Daemon -. "wake ping (no code)" .-> Push
    Push -. "APNs / FCM" .-> Phone
```

---

## 3. QR Pairing & Authentication Flow

Single-device model: pairing a new phone atomically revokes the previous paired device and closes its WebSockets.

```mermaid
sequenceDiagram
    actor User
    participant Host as agentd (Host)
    participant Phone as Mobile App

    User->>Host: Run `agentd pair` (local CLI/UI)
    Host->>Host: Generate 256-bit pairToken (60s TTL, single-use)
    Host-->>User: Display QR (urls, pairToken, certSpkiFp)

    User->>Phone: Scan QR
    Phone->>Phone: Dual-probe Tailscale & LAN URLs<br/>Verify TLS leaf SPKI == certSpkiFp
    Phone->>Host: POST /api/pair/exchange<br/>{pairToken, deviceName, devicePubKey}
    Host->>Host: Consume pairToken atomically<br/>Generate 4-digit SAS
    Host-->>User: Show "Pair iPhone? Code: 4821" [Confirm]
    Phone-->>User: Show "Code: 4821"
    User->>Host: Click Confirm
    Host->>Host: Revoke old device, issue bearerToken<br/>+ read-only widgetToken (status:read)
    Host-->>Phone: 200 OK {deviceId, bearerToken, widgetToken, hostName}
    Phone->>Phone: Store tokens in Keychain / Keystore (ThisDeviceOnly)
    Phone->>Host: WSS /ws (Authorization: Bearer + DPoP signature)
    Host-->>Phone: Replay missed events (seq > last_seq) + live stream
```

---

## 4. Host Policy Gate & Widget Refresh Flow

> [!NOTE]
> Under the monitor-only direction, pending `ask` approvals are resolved locally on the host (or via T3 Code) rather than from the Hextrail mobile app. The daemon policy gate, `actionHash` verification, read-only WSS status broadcast, and widget summary refresh flow remain active.

```mermaid
flowchart LR
    Agent["Agent CLI requests tool\ne.g. bash: rm -rf dist"] --> Policy["Daemon Policy Engine\nallow / ask / deny\nrealpath containment"]
    Policy -- "allow" --> Exec["Execute locally"]
    Policy -- "deny" --> Reject["Return denied"]
    Policy -- "ask" --> Gate["Insert pending approval\nHash(tool, args, cwd)\nPause agent stdin"]
    Gate --> WS["Broadcast read-only event on WSS"]
    Gate -. "optional" .-> Wake["Send {wake: true} to Push Worker"]
    Wake -. "APNs / FCM" .-> Widget["Widget reload / Local Alert"]
    WS --> Mobile["Mobile Companion (Read-Only)\nShows waiting_approval badge"]
    HostApproval["Host Local CLI / T3 Code\nApprove or Reject"] -- "resolve_approval" --> Gate
    Gate -- "approved" --> Exec
    Gate -- "rejected / timeout" --> Reject
```

---

## 5. SQLite Schema (`PRAGMA journal_mode = WAL`)

```sql
CREATE TABLE threads (
  id                  TEXT PRIMARY KEY,              -- UUIDv7
  title               TEXT NOT NULL,
  provider            TEXT NOT NULL,                 -- 'claude_code' | 'codex' | 'opencode' | 'pty'
  provider_session_id TEXT,                          -- Native CLI ID for --resume
  cwd                 TEXT NOT NULL,
  model               TEXT,
  status              TEXT NOT NULL,                 -- 'idle' | 'running' | 'waiting_approval' | 'error' | 'interrupted' | 'archived'
  last_seq            INTEGER NOT NULL DEFAULT 0,
  last_preview        TEXT NOT NULL DEFAULT '',
  active_pid          INTEGER,
  last_activity_at    INTEGER NOT NULL,
  created_at          INTEGER NOT NULL
);
CREATE INDEX idx_threads_status_activity ON threads(status, last_activity_at DESC);

CREATE TABLE events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,    -- Global cursor
  thread_id    TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,                     -- Per-thread 1..N cursor
  kind         TEXT NOT NULL,                        -- 'user_prompt' | 'assistant_delta' | 'tool_call' | 'tool_result' | 'approval_requested' | 'approval_resolved' | 'pty_output' | 'status_change' | 'error'
  payload_json TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE(thread_id, seq)
);
CREATE INDEX idx_events_thread_seq ON events(thread_id, seq);

CREATE TABLE approvals (
  id                    TEXT PRIMARY KEY,
  thread_id             TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  tool_name             TEXT NOT NULL,
  input_json            TEXT NOT NULL,
  action_hash           TEXT NOT NULL,               -- SHA-256(tool, args, cwd)
  risk_level            TEXT NOT NULL,               -- 'low' | 'medium' | 'high'
  status                TEXT NOT NULL,               -- 'pending' | 'approved' | 'rejected' | 'expired'
  resolved_by_device_id TEXT REFERENCES devices(id),
  decision_note         TEXT,
  created_at            INTEGER NOT NULL,
  resolved_at           INTEGER
);
CREATE INDEX idx_approvals_pending ON approvals(created_at DESC) WHERE status = 'pending';

CREATE TABLE devices (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  token_hash        TEXT NOT NULL UNIQUE,            -- SHA-256(bearer_token)
  widget_token_hash TEXT NOT NULL UNIQUE,            -- SHA-256(widget_token, scope: status:read)
  public_key_jwk    TEXT NOT NULL,                   -- Device Secure Enclave / StrongBox key
  status            TEXT NOT NULL,                   -- 'active' | 'revoked'
  last_seen_at      INTEGER,
  last_ip           TEXT,
  paired_at         INTEGER NOT NULL,
  revoked_at        INTEGER
);

CREATE TABLE pairing_tokens (
  token_hash  TEXT PRIMARY KEY,
  sas_code    TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  consumed_at INTEGER
);
```

---

## 6. API Contract

### QR Payload
```text
t3pair://v1?ts=https://100.88.12.4:8443&lan=https://mbp.local:8443&fp=sha256:...&tok=...
```

### WebSocket (`WSS /ws`)
- **Client Commands (all include `reqId`):**
  - `hello`: `{ "type": "hello", "cursors": { "thr_...": 42 }, "globalCursor": 1080 }` *(used by mobile companion for read-only replay + live stream)*
  - *(Host-local / protocol-only — not exposed in monitor-only mobile companion)* `send_prompt`: `{ "type": "send_prompt", "reqId": "req_1", "threadId": "thr_...", "text": "..." }`
  - *(Host-local / protocol-only — not exposed in monitor-only mobile companion)* `resolve_approval`: `{ "type": "resolve_approval", "reqId": "req_2", "approvalId": "apr_...", "decision": "approve" | "reject", "actionHash": "..." }`
  - *(Host-local / protocol-only — not exposed in monitor-only mobile companion)* `interrupt_thread`: `{ "type": "interrupt_thread", "reqId": "req_3", "threadId": "thr_..." }`
- **Server Events:**
  - `ack`, `replay_batch`, `event` (`globalId`, `threadId`, `seq`, `kind`, `ts`, `data`).
  - 15s heartbeat `ping` frames; drop socket after 3 missed `pong`s.

### Lightweight Widget Summary (`GET /api/summary`)
Authenticated with the read-only `status:read` widget token. Supports `ETag` / `304 Not Modified`, capped to `< 1.5 KB` and safe for lock screens (no code, file paths, or raw commands).

```json
{
  "ts": 1797314701000,
  "host": { "name": "ocgt-mbp", "online": true },
  "counts": { "waitingApproval": 1, "running": 2, "error": 0, "idle": 3 },
  "items": [
    {
      "id": "thr_01J...",
      "title": "Fix auth middleware",
      "repo": "hextrail",
      "branch": "feat/jwt",
      "status": "waiting_approval",
      "updatedAt": 1797314680000
    }
  ]
}
```

---

## 7. Mobile App & Home Screen Widget UX

### Core Screens (Monitor-Only)
1. **QR Scan Onboarding:** Camera viewfinder + manual URL fallback. Dual-probes LAN (1.5s timeout) and Tailscale concurrently.
2. **Threads List:** Persistent connection status pill (`LAN`, `Tailscale`, `Reconnecting`, `Host Asleep`). Pinned sort order: `Waiting Approval` > `Running` > `Error` > `Idle` / `Done`.
3. **Thread Detail (Read-Only):** Segmented `Stream` | `Diff (N files)` toggle. Unified mobile diff only. Displays read-only status banners (including pending approval notices pointing back to the host / T3 Code) with **no** phone-side prompt input, approve/reject, or interrupt actions.
4. **Settings:** Host diagnostics (TLS, auth, LAN/Tailscale latency, WS upgrade), widget sync status, notification preferences, Re-pair, and Revoke Device.

### Home Screen Widgets & Live Activities
See [agent-monitor-phase3-contract.md](./agent-monitor-phase3-contract.md) for the complete pinned Phase 3 specification (shared config keys, Keychain/Keystore token storage, deep links, and native prebuild/SPKI follow-ups).

- **Small Widget (2x2):** Host dot + priority hero metric (`1 NEEDS APPROVAL` / `2 RUNNING` / `1 ERROR` / `ALL IDLE` / `HOST ASLEEP` / `PAIR REQUIRED`) + top thread title + freshness timestamp.
- **Medium Widget (4x2):** Host header + counts + up to 3 deep-linked rows (`t3app://thread/<id>`).
- **Offline / Stale States:**
  - `< 2 min`: Normal.
  - `2–15 min`: Muted tint, spinners freeze to pause icon, shows `Last seen Xm ago`.
  - `>= 15 min` or connection refused: `Host Asleep` state, clears running animations.
  - Missing token or `401`/`403`: Fail closed (`PAIR REQUIRED`), clears cached summary items.
- **Refresh:** Baseline uses OS-scheduled `GET /api/summary` polling (~15–30 min, `$0`) with `ETag` / `304 Not Modified`. Optional Phase 4 stateless push worker sends `{wake: true}` for 1–3s alerts and iOS Live Activities.

---

## 8. Security Threat Model Summary

| Threat | Mitigation |
| :--- | :--- |
| Internet / public Wi-Fi exposure | Bind `127.0.0.1` + Tailscale IP (`100.64/10`) only. Refuse `0.0.0.0` without `--unsafe-bind`. |
| Rogue tailnet node | Tailscale LocalAPI `whois(srcIP)` owner check + mandatory bearer token. |
| Leaked bearer token | 256-bit token stored hashed + bound to non-exportable device keypair (DPoP-style request signing). |
| Shoulder-surfed QR | 60s TTL, single-use atomic consume, 4-digit SAS confirmation on desktop, 5-attempt lockout. |
| LAN MITM | TLS 1.3 + out-of-band SPKI hash pinning from QR (survives Wi-Fi IP changes). |
| Browser CSRF / DNS rebinding | Strict `Host` allowlist, reject any `Origin` header, no cookies/CORS. |
| Prompt injection / unsafe exec | Daemon-enforced host-local `allow/ask/deny` policy, `realpath` workspace containment, single-use action-hash approvals; phone companion is read-only (cannot execute or approve). |
| Lock screen data leak | Separate `status:read` widget token (403 on writes) + redacted summary (no code/paths/commands). |
| Creator server snooping | Zero creator backend for code/keys; optional push worker is open-source, stateless, zero logs, content-free `{wake: true}` default. |

---

## 9. Monorepo Layout & Phased MVP Roadmap

```text
/
├─ apps/
│  ├─ daemon/        # Node/Bun host daemon (agentd)
│  ├─ mobile/        # Expo/RN monitor-only companion + widgets/ (iOS WidgetKit + Android Glance)
│  └─ push-worker/   # Optional stateless Cloudflare Worker
├─ packages/
│  ├─ protocol/      # Shared Zod schemas, WS frames, error codes
│  ├─ crypto/        # Pairing, SPKI pinning, request signing, AEAD
│  └─ policy/        # Rule engine + realpath containment + fuzz tests
└─ docs/
   ├─ agent-monitor-design.md
   ├─ agent-monitor-phase1-contract.md
   ├─ agent-monitor-phase2-contract.md
   └─ agent-monitor-phase3-contract.md
```

- **Phase 1 — Daemon Core (Local Only) [Complete]:** `agentd`, `protocol`, 1 CLI adapter, SQLite WAL event store, `allow/ask/deny` policy + path-escape tests, secret redaction, loopback bind only.
- **Phase 2 — Pairing & Monitor MVP [Complete]:** Tailscale/LAN TLS + SPKI pinning, 60s QR + 4-digit SAS pairing, device-key signing, single-device instant revoke, and mobile companion MVP (pairing, threads list, live stream, diff, settings). *(Historical note: Phase 2 originally prototyped interactive approval/prompt controls; under the monitor-only direction, mobile is read-only monitoring while approvals stay on host / T3 Code.)*
- **Phase 3 — Home Screen Widgets [In Progress]:** Scoped `status:read` token, `GET /api/summary` (`ETag`/`304`), WidgetKit (iOS) & Glance (Android) small/medium layouts, stale/asleep & fail-closed handling, shared App Group / Keychain / SharedPreferences / Keystore config contract (native prebuild + SPKI pinning wiring follow-up). See [agent-monitor-phase3-contract.md](./agent-monitor-phase3-contract.md).
- **Phase 4 — Optional Push & Distribution [In Progress]:** Implemented except the native ActivityKit bridge, Xcode targets and store distribution. Stateless wake worker (`{wake: true}` + optional AEAD), iOS Live Activities, signed releases + CI zero-egress privacy test.
