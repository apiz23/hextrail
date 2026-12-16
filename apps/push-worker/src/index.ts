const WAKE_PATH = '/v1/wake';
const MAX_BODY_BYTES = 4096;
const MIN_TOKEN_LENGTH = 16;
const MIN_AEAD_LENGTH = 16;
const MAX_AEAD_LENGTH = 2048;
const UPSTREAM_TIMEOUT_MS = 5000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const ALLOWED_BODY_KEYS = new Set(['wake', 'aead']);

export interface Env {
  PUSH_WORKER_TOKEN?: string;
  PUSH_UPSTREAM_URL?: string;
  PUSH_UPSTREAM_TOKEN?: string;
}

export interface WakePayload {
  wake: true;
  aead?: string;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  };
  return new Response(JSON.stringify(body), { status, headers });
}

export function isValidUpstreamUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return false;
  }
  if (parsed.protocol === 'https:') {
    return parsed.hostname.length > 0;
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  }
  return false;
}

function isValidWorkerToken(raw: unknown): raw is string {
  if (typeof raw !== 'string') {
    return false;
  }
  if (raw.length < MIN_TOKEN_LENGTH || raw.trim().length < MIN_TOKEN_LENGTH) {
    return false;
  }
  return !/\s/.test(raw);
}

function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function extractBearerToken(header: string | null): string | null {
  if (header === null) {
    return null;
  }
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

function isJsonContentType(header: string | null): boolean {
  if (header === null) {
    return false;
  }
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413 }> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const trimmed = contentLengthHeader.trim();
    if (/^\d+$/.test(trimmed)) {
      const declared = Number(trimmed);
      if (declared > maxBytes) {
        return { ok: false, status: 413 };
      }
    }
  }

  if (request.body === null) {
    return { ok: false, status: 400 };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(combined);
    return { ok: true, text };
  } catch {
    return { ok: false, status: 400 };
  }
}

function parseAndValidateWakeBody(rawText: string): WakePayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0 || keys.length > 2) {
    return null;
  }
  for (const key of keys) {
    if (!ALLOWED_BODY_KEYS.has(key)) {
      return null;
    }
  }

  if (record['wake'] !== true) {
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(record, 'aead')) {
    const aead = record['aead'];
    if (
      typeof aead !== 'string' ||
      aead.length < MIN_AEAD_LENGTH ||
      aead.length > MAX_AEAD_LENGTH ||
      !BASE64URL_RE.test(aead)
    ) {
      return null;
    }
    return { wake: true, aead };
  }

  return { wake: true };
}

export async function handleWakeRequest(request: Request, env: Env): Promise<Response> {
  // Reject any browser Origin header outright (no CORS).
  if (request.headers.has('origin')) {
    return jsonResponse(403, { error: 'forbidden' });
  }

  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return jsonResponse(400, { error: 'invalid_request' });
  }

  if (pathname !== WAKE_PATH) {
    return jsonResponse(404, { error: 'not_found' });
  }

  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'method_not_allowed' }, { allow: 'POST' });
  }

  // Fail closed when required configuration is missing or weak.
  if (!isValidWorkerToken(env?.PUSH_WORKER_TOKEN) || !isValidUpstreamUrl(env?.PUSH_UPSTREAM_URL)) {
    return jsonResponse(503, { error: 'misconfigured' });
  }

  const presentedToken = extractBearerToken(request.headers.get('authorization'));
  if (presentedToken === null || !constantTimeEqual(presentedToken, env.PUSH_WORKER_TOKEN)) {
    return jsonResponse(401, { error: 'unauthorized' });
  }

  if (!isJsonContentType(request.headers.get('content-type'))) {
    return jsonResponse(415, { error: 'unsupported_media_type' });
  }

  const bodyResult = await readBoundedBody(request, MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return bodyResult.status === 413
      ? jsonResponse(413, { error: 'payload_too_large' })
      : jsonResponse(400, { error: 'invalid_payload' });
  }

  const sanitized = parseAndValidateWakeBody(bodyResult.text);
  if (sanitized === null) {
    return jsonResponse(400, { error: 'invalid_payload' });
  }

  const upstreamHeaders: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (typeof env.PUSH_UPSTREAM_TOKEN === 'string' && env.PUSH_UPSTREAM_TOKEN.length > 0) {
    upstreamHeaders['authorization'] = `Bearer ${env.PUSH_UPSTREAM_TOKEN}`;
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(env.PUSH_UPSTREAM_URL, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify(sanitized),
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return jsonResponse(502, { error: 'upstream_failed' });
  }

  await upstreamResponse.body?.cancel().catch(() => {});

  if (!upstreamResponse.ok) {
    return jsonResponse(502, { error: 'upstream_failed' });
  }

  return jsonResponse(202, { accepted: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleWakeRequest(request, env);
  },
};
