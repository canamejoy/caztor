import { bodyLimit } from "hono/body-limit";
import type { MiddlewareHandler } from "hono";
import { timingSafeEqual } from "./token.ts";

export const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const TOKEN_HEADER = "x-caztor-token";

export interface SecurityConfig {
  /** The per-launch secret every API request must carry in `X-Caztor-Token`. */
  token: string;
  /** Exact `Host` header values, fixed at startup (for example `127.0.0.1:4173`). Never derived from a request. */
  allowedHosts: readonly string[];
  /** Exact `Origin` values, fixed at startup (for example `http://127.0.0.1:4173`). Never derived from a request. */
  allowedOrigins: readonly string[];
  /** Route that receives raw uploads. Defaults to `/api/files/upload`. */
  uploadPath?: string;
}

export const DEFAULT_UPLOAD_PATH = "/api/files/upload";

/** Scripts stay strict; only styles may be inline because CodeMirror and the pane library inject style elements. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const SAFE_METHODS = new Set(["GET", "HEAD"]);

function reject(status: 401 | 403 | 413 | 415, error: string): Response {
  return Response.json({ error }, { status });
}

function mediaType(header: string | undefined): string {
  return (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * Response headers on every response, then the request gate in order: Host, Origin, preflight, token, content type, body size.
 * Every allowlist comes from `config`; nothing is read from the request to widen it.
 */
export function securityMiddleware(config: SecurityConfig): MiddlewareHandler[] {
  const uploadPath = config.uploadPath ?? DEFAULT_UPLOAD_PATH;
  const hosts = new Set(config.allowedHosts);
  const origins = new Set(config.allowedOrigins);

  const headers: MiddlewareHandler = async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  };

  const host: MiddlewareHandler = async (c, next) => {
    const value = c.req.header("host");
    if (value === undefined || !hosts.has(value)) return reject(403, "host_not_allowed");
    await next();
  };

  const origin: MiddlewareHandler = async (c, next) => {
    const value = c.req.header("origin");
    if (value !== undefined && !origins.has(value)) return reject(403, "origin_not_allowed");
    if (value === undefined && !SAFE_METHODS.has(c.req.method)) return reject(403, "origin_required");
    await next();
  };

  const preflight: MiddlewareHandler = async (c, next) => {
    if (c.req.method === "OPTIONS") return reject(403, "preflight_refused");
    await next();
  };

  const api = (handler: MiddlewareHandler): MiddlewareHandler => {
    return async (c, next) => (c.req.path.startsWith("/api/") ? handler(c, next) : next());
  };

  const token: MiddlewareHandler = async (c, next) => {
    if (!timingSafeEqual(c.req.header(TOKEN_HEADER) ?? "", config.token)) return reject(401, "token_required");
    await next();
  };

  const contentType: MiddlewareHandler = async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method)) {
      const expected = c.req.path === uploadPath ? "application/octet-stream" : "application/json";
      if (mediaType(c.req.header("content-type")) !== expected) return reject(415, "unsupported_content_type");
    }
    await next();
  };

  const size: MiddlewareHandler = async (c, next) => {
    const maxSize = c.req.path === uploadPath ? MAX_UPLOAD_BYTES : MAX_JSON_BYTES;
    return bodyLimit({ maxSize, onError: () => reject(413, "body_too_large") })(c, next);
  };

  return [headers, host, origin, preflight, api(token), api(contentType), api(size)];
}
