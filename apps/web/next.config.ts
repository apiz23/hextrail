import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const configDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(configDir, "../..");

const isProduction = process.env.NODE_ENV === "production";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProduction ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  // Next 15.5's draggable dev indicator calls `releasePointerCapture()`
  // unconditionally. On Firefox/touch, the browser has already released the
  // pointer by the time the drag ends, which throws:
  //   NotFoundError: Element.releasePointerCapture: Invalid pointer id
  // Upstream fix: vercel/next.js#98506. Until this app moves to a fixed Next
  // release, disabling the indicator removes the failing draggable element.
  devIndicators: false,
  outputFileTracingExcludes: {
    "/*": [".hextrail/**", "**/.hextrail/**", "**/*.db", "**/*.db-wal", "**/*.db-shm"],
  },

  // No `transpilePackages` for the SDK. It now resolves through its published
  // `dist` output via the package `exports` map — the same path an external
  // consumer takes. Compiling it from source instead would hide a broken
  // `exports`/`dist` configuration until publish time, and would let web depend
  // on internals that the published package does not expose.
  //
  // `packages/sdk` must therefore be built before `next build`. The root
  // `build` script handles that ordering.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
