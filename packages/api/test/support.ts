import type { Hono } from "hono";
import { createApp, UPLOAD_PATH, type ApiDeps, type SecurityConfig } from "../src/app.ts";

export const TOKEN = "launch-token-0123456789abcdef";
export const HOST = "127.0.0.1:4173";
export const ORIGIN = "http://127.0.0.1:4173";

export const security: SecurityConfig = {
  token: TOKEN,
  allowedHosts: ["127.0.0.1:4173", "localhost:4173"],
  allowedOrigins: ["http://127.0.0.1:4173", "http://localhost:4173"],
};

/** A port whose every method fails loudly: the gate tests must never reach a store or state. */
function unusedPort<T extends object>(name: string): T {
  return new Proxy({}, { get: () => () => Promise.reject(new Error(`${name} is not used by the gate tests`)) }) as T;
}

/** Deps for tests that only exercise the security gate; no probe route reads them. */
export const gateDeps: ApiDeps = {
  projectName: "probe",
  store: unusedPort("store"),
  state: unusedPort("state"),
};

/** An app with probe routes whose handlers record that they ran. */
export function probeApp(config: SecurityConfig = security): { app: Hono; calls: string[] } {
  const app = createApp(gateDeps, config);
  const calls: string[] = [];
  app.get("/api/ping", (c) => {
    calls.push("GET /api/ping");
    return c.json({ ok: true });
  });
  app.post("/api/echo", async (c) => {
    calls.push("POST /api/echo");
    return c.json({ bytes: (await c.req.arrayBuffer()).byteLength });
  });
  app.delete("/api/echo", (c) => {
    calls.push("DELETE /api/echo");
    return c.json({ ok: true });
  });
  app.post(UPLOAD_PATH, async (c) => {
    calls.push(`POST ${UPLOAD_PATH}`);
    return c.json({ bytes: (await c.req.arrayBuffer()).byteLength });
  });
  app.get("/index.html", (c) => {
    calls.push("GET /index.html");
    return c.html("<!doctype html><title>Caztor</title>");
  });
  return { app, calls };
}

export function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { host: HOST, "x-caztor-token": TOKEN, ...extra };
}

export function writeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return headers({ origin: ORIGIN, "content-type": "application/json", ...extra });
}
