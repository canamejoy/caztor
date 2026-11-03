import type { Context, Hono } from "hono";
import type { ApiDeps } from "../deps.ts";
import { errorResponse, isRecord, readJson } from "../http.ts";
import { plainPage, remoteAddressOf, sessionCookie, userOf } from "../users.ts";

const STATUS = { invalid_name: 400, not_found: 404, host_refused: 409, not_exposed: 409, busy: 503, io: 500, unsafe: 500, corrupt: 500 } as const;
const PAGE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
/** The same page for a used, expired or unknown link: nobody learns which. */
const REFUSED = plainPage("This link cannot be used", "Ask the host for a new invite link.");

/**
 * Host-only collaborator management under `/api/users`, and the two one-time links, `/invite/<code>` and
 * `/host/<code>`, that turn into a cookie session. The links are page navigations, so they sit outside the API.
 */
export function userRoutes(app: Hono, deps: ApiDeps): void {
  const hostOnly = (c: Context) => (userOf(c)?.role === "host" ? null : errorResponse(c, 403, "host_only", "Only the host can manage collaborators."));
  const unavailable = (c: Context) => errorResponse(c, 503, "not_available", "This server cannot keep collaborators: it has no configuration folder.");

  app.get("/api/users", async (c: Context) => {
    const refused = hostOnly(c);
    if (refused !== null) return refused;
    if (deps.users === undefined) return unavailable(c);
    const listed = await deps.users.list();
    if (!listed.ok) return errorResponse(c, STATUS[listed.error.code], listed.error.code, listed.error.message);
    return c.json({ users: listed.value.filter((user) => user.role === "collaborator") });
  });

  app.post("/api/users/invites", async (c: Context) => {
    const refused = hostOnly(c);
    if (refused !== null) return refused;
    if (deps.users === undefined) return unavailable(c);
    const body = await readJson(c);
    if (!body.ok) return errorResponse(c, 400, "invalid_json", "The request body is not valid JSON.");
    const name = isRecord(body.value) ? body.value["name"] : undefined;
    const invited = await deps.users.invite(typeof name === "string" ? name : "");
    if (!invited.ok) return errorResponse(c, STATUS[invited.error.code], invited.error.code, invited.error.message);
    return c.json(invited.value, 201);
  });

  app.delete("/api/users/:id", async (c: Context) => {
    const refused = hostOnly(c);
    if (refused !== null) return refused;
    if (deps.users === undefined) return unavailable(c);
    const revoked = await deps.users.revoke(c.req.param("id") ?? "");
    if (!revoked.ok) return errorResponse(c, STATUS[revoked.error.code], revoked.error.code, revoked.error.message);
    return c.json({ revoked: true });
  });

  const redeem = (kind: "invite" | "host") => async (c: Context) => {
    const users = deps.users;
    if (users === undefined) return c.body(REFUSED, 403, PAGE_HEADERS);
    const address = remoteAddressOf(c);
    const secret = await users.redeem(kind, c.req.param("code") ?? "");
    if (secret === null) {
      // Only failures count and only failures are refused, so others' bad tries never lock a valid link out.
      const limited = users.redemptions.limited(address);
      users.redemptions.hit(address);
      return limited ? c.body(plainPage("Too many tries", "Wait a minute, then open the link again."), 429, PAGE_HEADERS) : c.body(REFUSED, 403, PAGE_HEADERS);
    }
    const secure = users.secureCookies || new URL(c.req.url).protocol === "https:";
    // A page that moves on by itself rather than a 302: after a link opened from another site, a SameSite=Strict
    // cookie is only sent once the navigation starts from this site.
    const page = plainPage("Signed in", "Opening Caztor.", '<meta http-equiv="refresh" content="0;url=/">');
    return c.body(page, 200, { ...PAGE_HEADERS, "set-cookie": sessionCookie(secret, secure) });
  };
  app.get("/invite/:code", redeem("invite"));
  app.get("/host/:code", redeem("host"));
}
