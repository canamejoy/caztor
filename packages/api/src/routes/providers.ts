import { parseModel, PROVIDER_IDS } from "@caztor/core";
import type { ProjectConfigFinding, ProviderId, ProviderStatus } from "@caztor/core";
import type { Context, Hono } from "hono";
import type { ApiDeps } from "../deps.ts";
import { errorResponse, isRecord, readJson } from "../http.ts";

const isProvider = (value: unknown): value is ProviderId => typeof value === "string" && (PROVIDER_IDS as readonly string[]).includes(value);

const UNKNOWN_PROVIDER = "The provider must be claude, opencode or codex.";

function unavailable(provider: ProviderId, reason: string): ProviderStatus {
  return { provider, installed: false, unavailableReason: reason, requiresModel: false };
}

/**
 * `GET /api/providers`, `POST /api/providers/recheck`, `PUT /api/providers/selected` and `PUT /api/providers/:id/model`.
 * Detection runs once per provider and is cached until a re-check, because it starts the CLI.
 */
export function providerRoutes(app: Hono, deps: ApiDeps): void {
  const runners = deps.agents?.runners ?? {};
  const cache = new Map<ProviderId, ProviderStatus>();

  async function detect(provider: ProviderId): Promise<ProviderStatus> {
    const runner = runners[provider];
    if (runner === undefined) {
      return unavailable(provider, deps.agents === undefined ? "Agents are not set up in this server." : `Support for ${provider} is not available yet.`);
    }
    try {
      return await runner.detect();
    } catch (error) {
      return unavailable(provider, `${provider} could not be checked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function statuses(refresh: boolean): Promise<ProviderStatus[]> {
    for (const provider of PROVIDER_IDS) {
      if (refresh || !cache.has(provider)) cache.set(provider, await detect(provider));
    }
    return PROVIDER_IDS.map((provider) => cache.get(provider)!);
  }

  /** The project files that make this provider's CLI run programs, or null. Read fresh every time: it is cheap and must be current. */
  async function projectConfigOf(provider: ProviderId): Promise<ProjectConfigFinding | null> {
    try {
      return (await runners[provider]?.projectConfig?.()) ?? null;
    } catch {
      return null;
    }
  }

  async function listing(c: Context, refresh = false): Promise<Response> {
    const found = await statuses(refresh);
    const state = await deps.state.load();
    const configs = new Map(await Promise.all(found.map(async (status) => [status.provider, await projectConfigOf(status.provider)] as const)));
    return c.json({
      selected: state.selectedProvider,
      providers: found.map((status) => ({
        id: status.provider,
        installed: status.installed,
        ...(status.unavailableReason === undefined ? {} : { unavailableReason: status.unavailableReason }),
        ...(status.version === undefined ? {} : { version: status.version }),
        ...(status.versionWarning === undefined ? {} : { versionWarning: status.versionWarning }),
        ...(status.models === undefined ? {} : { models: status.models }),
        requiresModel: status.requiresModel,
        ...(status.supportsModel === false ? { supportsModel: false } : {}),
        ...(status.note === undefined ? {} : { note: status.note }),
        ...(configs.get(status.provider) == null
          ? {}
          : {
              projectConfig: {
                files: configs.get(status.provider)!.files,
                fingerprint: configs.get(status.provider)!.fingerprint,
                confirmed: state.projectCliConfigTrusted[status.provider] === configs.get(status.provider)!.fingerprint,
              },
            }),
        model: state.models[status.provider] ?? null,
      })),
    });
  }

  app.get("/api/providers", (c: Context) => listing(c));

  app.post("/api/providers/recheck", (c: Context) => listing(c, true));

  app.put("/api/providers/selected", async (c: Context) => {
    const body = await readJson(c);
    if (!body.ok) return errorResponse(c, 400, "invalid_json", "The request body is not valid JSON.");
    const provider = isRecord(body.value) ? body.value["provider"] : undefined;
    if (!isProvider(provider)) return errorResponse(c, 400, "invalid_provider", UNKNOWN_PROVIDER);
    await deps.state.update({ selectedProvider: provider });
    return listing(c);
  });

  app.post("/api/providers/:id/project-config/trust", async (c: Context) => {
    const id = c.req.param("id");
    if (!isProvider(id)) return errorResponse(c, 404, "unknown_provider", UNKNOWN_PROVIDER);
    const body = await readJson(c);
    if (!body.ok) return errorResponse(c, 400, "invalid_json", "The request body is not valid JSON.");
    const fingerprint = isRecord(body.value) ? body.value["fingerprint"] : undefined;
    if (typeof fingerprint !== "string" || fingerprint === "") return errorResponse(c, 400, "invalid_fingerprint", 'The request must have a "fingerprint" field.');
    const current = await projectConfigOf(id);
    if (current === null) return errorResponse(c, 409, "no_project_config", "This project has no CLI configuration that needs to be trusted.");
    // The user confirms what was shown. If the files changed since, nothing is stored and the dialog must be shown again.
    if (current.fingerprint !== fingerprint) {
      return errorResponse(c, 409, "project_config_changed", "The project's CLI configuration changed since it was shown. Review it again.");
    }
    const { projectCliConfigTrusted } = await deps.state.load();
    await deps.state.update({ projectCliConfigTrusted: { ...projectCliConfigTrusted, [id]: current.fingerprint } });
    return listing(c);
  });

  app.put("/api/providers/:id/model", async (c: Context) => {
    const id = c.req.param("id");
    if (!isProvider(id)) return errorResponse(c, 404, "unknown_provider", UNKNOWN_PROVIDER);
    const body = await readJson(c);
    if (!body.ok) return errorResponse(c, 400, "invalid_json", "The request body is not valid JSON.");
    if (!isRecord(body.value) || !("model" in body.value)) return errorResponse(c, 400, "invalid_model", 'The request must have a "model" field.');
    const parsed = parseModel(body.value["model"]);
    if (!parsed.ok) return errorResponse(c, 400, "invalid_model", parsed.message);
    const { models } = await deps.state.load();
    const { [id]: _previous, ...others } = models;
    await deps.state.update({ models: parsed.value === null ? others : { ...others, [id]: parsed.value } });
    return listing(c);
  });
}
