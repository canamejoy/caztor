import { parseRelPath } from "@caztor/core";
import type { ContentHash, RelPath } from "@caztor/core";
import type { Context, Hono } from "hono";
import type { ApiDeps } from "../deps.ts";
import { errorResponse, isRecord, readJson } from "../http.ts";
import { storeErrorResponse } from "../store-errors.ts";

const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

/** The `path` query parameter as a validated project path, or the error response to return. */
function pathParam(c: Context): Parsed<RelPath> {
  const raw = c.req.query("path");
  if (raw === undefined) return { ok: false, response: errorResponse(c, 400, "invalid_path", 'The "path" parameter is required.') };
  const parsed = parseRelPath(raw);
  return parsed.ok ? parsed : { ok: false, response: storeErrorResponse(c, parsed.error) };
}

/** A JSON object body, or the 400 response to return. */
async function jsonObject(c: Context): Promise<Parsed<Record<string, unknown>>> {
  const body = await readJson(c);
  if (!body.ok) return { ok: false, response: errorResponse(c, 400, "invalid_json", "The request body is not valid JSON.") };
  if (!isRecord(body.value)) {
    return { ok: false, response: errorResponse(c, 400, "invalid_body", "The request body must be a JSON object.") };
  }
  return { ok: true, value: body.value };
}

/** Project file routes: tree, text read and hash-checked write, and creation. All sit behind the security gate. */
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

  app.put("/api/files/content", async (c: Context) => {
    const path = pathParam(c);
    if (!path.ok) return path.response;
    const body = await jsonObject(c);
    if (!body.ok) return body.response;
    const { content, baseHash } = body.value;
    if (typeof content !== "string") return errorResponse(c, 400, "invalid_body", 'The "content" field must be a string.');
    if (baseHash !== null && (typeof baseHash !== "string" || !HASH_PATTERN.test(baseHash))) {
      return errorResponse(c, 400, "invalid_body", 'The "baseHash" field must be the hash the edit was based on, or null for a new file.');
    }
    const written = await store.write(path.value, new TextEncoder().encode(content), baseHash as ContentHash | null);
    if (!written.ok) return storeErrorResponse(c, written.error);
    return c.json({ path: path.value, hash: written.value.hash });
  });

  app.post("/api/files", async (c: Context) => {
    const body = await jsonObject(c);
    if (!body.ok) return body.response;
    const { path: rawPath, kind } = body.value;
    if (typeof rawPath !== "string") return errorResponse(c, 400, "invalid_body", 'The "path" field must be a string.');
    if (kind !== "file" && kind !== "dir") return errorResponse(c, 400, "invalid_body", 'The "kind" field must be "file" or "dir".');
    const path = parseRelPath(rawPath);
    if (!path.ok) return storeErrorResponse(c, path.error);
    const created = kind === "dir" ? await store.mkdir(path.value) : await store.write(path.value, new Uint8Array(0), null);
    if (!created.ok) return storeErrorResponse(c, created.error);
    return c.json({ path: path.value, kind }, 201);
  });
}
