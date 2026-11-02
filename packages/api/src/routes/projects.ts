import type { Context, Hono } from "hono";
import type { ApiDeps } from "../deps.ts";
import { errorResponse, isRecord, readJson } from "../http.ts";

const STATUS = { invalid_path: 400, folder_refused: 403, not_found: 404, turn_running: 409 } as const;

/** `GET /api/projects` and `POST /api/projects/open`: the projects the navigator shows, and moving this server to one of them. */
export function projectRoutes(app: Hono, deps: ApiDeps): void {
  app.get("/api/projects", async (c: Context) => {
    if (deps.projects === undefined) return errorResponse(c, 503, "not_available", "This server cannot switch projects.");
    return c.json({ projects: await deps.projects.list() });
  });

  app.post("/api/projects/open", async (c: Context) => {
    if (deps.projects === undefined) return errorResponse(c, 503, "not_available", "This server cannot switch projects.");
    const body = await readJson(c);
    if (!body.ok) return errorResponse(c, 400, "invalid_json", "The request body is not valid JSON.");
    const path = isRecord(body.value) ? body.value["path"] : undefined;
    if (typeof path !== "string") return errorResponse(c, 400, "invalid_path", 'The folder must be a full path, for example "~/papers/my-paper".');
    const opened = await deps.projects.open(path);
    if (!opened.ok) return errorResponse(c, STATUS[opened.error.code], opened.error.code, opened.error.message);
    return c.json({ projects: await deps.projects.list() });
  });
}
