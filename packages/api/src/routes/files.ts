import { parseRelPath } from "@caztor/core";
import type { RelPath } from "@caztor/core";
import type { Context, Hono } from "hono";
import type { ApiDeps } from "../deps.ts";
import { errorResponse } from "../http.ts";
import { storeErrorResponse } from "../store-errors.ts";

type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

/** The `path` query parameter as a validated project path, or the error response to return. */
function pathParam(c: Context): Parsed<RelPath> {
  const raw = c.req.query("path");
  if (raw === undefined) return { ok: false, response: errorResponse(c, 400, "invalid_path", 'The "path" parameter is required.') };
  const parsed = parseRelPath(raw);
  return parsed.ok ? parsed : { ok: false, response: storeErrorResponse(c, parsed.error) };
}

/** Project file routes: tree and text read. All sit behind the security gate. */
export function fileRoutes(app: Hono, deps: ApiDeps): void {
  const { store } = deps;

  app.get("/api/files", async (c: Context) => c.json({ entries: await store.list() }));

  app.get("/api/files/content", async (c: Context) => {
    const path = pathParam(c);
    if (!path.ok) return path.response;
    const read = await store.readText(path.value);
    if (!read.ok) return storeErrorResponse(c, read.error);
    return c.json({ path: path.value, content: new TextDecoder().decode(read.value.bytes), hash: read.value.hash });
  });
}
