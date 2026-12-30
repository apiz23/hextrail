# @hextrail/push-worker

Optional, stateless, content-free wake relay for Hextrail (`agentd`) implemented as a Cloudflare Worker.

## Privacy & Security Model

- **Content-free / AEAD-only**: Strictly accepts only `{"wake":true}` or `{"wake":true,"aead":"<base64url>"}` (16–2048 base64url chars). Any unknown key (`prompt`, `code`, `title`, `path`, `command`, `token`, `device`, etc.) is rejected with `400`.
- **Stateless / zero storage**: Uses no KV, D1, R2, Durable Objects, or Cache API.
- **Zero logs**: Contains zero `console.*` calls and disables Cloudflare observability (`[observability] enabled = false`) in `wrangler.toml.example`.
- **No CORS**: Rejects any request containing an `Origin` header with `403`. Never emits `Access-Control-*` headers.
- **Fail-closed**: Returns `503` if `PUSH_WORKER_TOKEN` is missing or shorter than 16 characters, or if `PUSH_UPSTREAM_URL` is not a valid `https://` URL (loopback `http://127.0.0.1`, `http://localhost`, `http://[::1]` allowed for local tests only).
- **Bounded & non-echoing**: Enforces `POST /v1/wake`, `Content-Type: application/json`, 4096-byte body limit (`413`), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and generic error responses that never echo tokens or payload data.

## Deployment

1. Copy the example Wrangler config (do not commit `wrangler.toml` with real values):

   ```bash
   cd apps/push-worker
   cp wrangler.toml.example wrangler.toml
   ```

2. Edit `PUSH_UPSTREAM_URL` in `wrangler.toml` to point at your HTTPS push upstream endpoint.

3. Provision secrets via Wrangler (never put secrets in `wrangler.toml`):

   ```bash
   # Generate a strong bearer token (>= 16 chars, e.g. 32 random bytes):
   # openssl rand -hex 32
   npx wrangler secret put PUSH_WORKER_TOKEN

   # Optional bearer token forwarded to PUSH_UPSTREAM_URL:
   npx wrangler secret put PUSH_UPSTREAM_TOKEN
   ```

4. Deploy the Worker:

   ```bash
   npx wrangler deploy
   ```

5. Point `agentd` at the deployed Worker endpoint via environment variables:

   ```bash
   export HEXTRAIL_PUSH_WORKER_URL="https://<your-worker>.workers.dev/v1/wake"
   export HEXTRAIL_PUSH_WORKER_TOKEN="<same token as PUSH_WORKER_TOKEN>"
   agentd start
   ```
