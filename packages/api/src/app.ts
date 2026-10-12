import { Hono } from "hono";
import { DEFAULT_UPLOAD_PATH, securityMiddleware, type SecurityConfig } from "./security.ts";

export { DEFAULT_UPLOAD_PATH as UPLOAD_PATH, MAX_JSON_BYTES, MAX_UPLOAD_BYTES } from "./security.ts";
export type { SecurityConfig } from "./security.ts";

/** Ports and services the routes need. Routes are added slice by slice. */
export interface ApiDeps {}

/**
 * Builds the HTTP app. The security gate is registered first, so every route added afterwards,
 * API or static, is only reachable through it.
 */
export function createApp(_deps: ApiDeps, security: SecurityConfig): Hono {
  const app = new Hono();
  for (const middleware of securityMiddleware(security)) app.use("*", middleware);
  return app;
}
