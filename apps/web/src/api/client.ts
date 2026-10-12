import type { ApiClient, FileContent, FileEntry, Session, Settings } from "./types.ts";

export const TOKEN_HEADER = "X-Caztor-Token";

/** A failed request: the stable code and readable message of the API's error body, or a generic one. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly path: string | undefined;
  readonly currentHash: string | null | undefined;

  constructor(init: { status: number; code: string; message: string; path?: string | undefined; currentHash?: string | null | undefined }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.path = init.path;
    this.currentHash = init.currentHash;
  }
}

export interface ApiClientOptions {
  token: string;
  fetch?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  if (isRecord(body) && typeof body["error"] === "string" && typeof body["message"] === "string") {
    return new ApiError({
      status: response.status,
      code: body["error"],
      message: body["message"],
      path: typeof body["path"] === "string" ? body["path"] : undefined,
      currentHash: typeof body["currentHash"] === "string" || body["currentHash"] === null ? body["currentHash"] : undefined,
    });
  }
  return new ApiError({
    status: response.status,
    code: "http_error",
    message: `The server answered with an unexpected error (${response.status}).`,
  });
}

/** The typed client for the local API. Every request carries the launch token; state-changing ones declare their content type. */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function request<T>(method: string, url: string, body?: { type: string; data: BodyInit }): Promise<T> {
    const headers: Record<string, string> = { [TOKEN_HEADER]: options.token };
    // The server requires a content type on every non-GET request, DELETE included.
    if (method !== "GET") headers["Content-Type"] = body?.type ?? "application/json";
    let response: Response;
    try {
      const init: RequestInit = { method, headers };
      if (body !== undefined) init.body = body.data;
      response = await doFetch(url, init);
    } catch {
      throw new ApiError({ status: 0, code: "network", message: "Cannot reach the Caztor server. Check that it is still running." });
    }
    if (!response.ok) throw await toApiError(response);
    return (await response.json()) as T;
  }

  const json = (value: unknown) => ({ type: "application/json", data: JSON.stringify(value) });
  const query = (params: Record<string, string>) => new URLSearchParams(params).toString().replaceAll("+", "%20");

  return {
    getSession: () => request<Session>("GET", "/api/session"),
    patchSettings: async (patch) => (await request<{ settings: Settings }>("PATCH", "/api/settings", json(patch))).settings,
    listFiles: async () => (await request<{ entries: FileEntry[] }>("GET", "/api/files")).entries,
    readFile: (path) => request<FileContent>("GET", `/api/files/content?${query({ path })}`),
    async createEntry(path, kind) {
      await request("POST", "/api/files", json({ path, kind }));
    },
    async renameEntry(from, to) {
      await request("POST", "/api/files/rename", json({ from, to }));
    },
    async deleteEntry(path, { recursive }) {
      await request("DELETE", `/api/files?${query(recursive ? { path, recursive: "true" } : { path })}`);
    },
    async uploadFile(path, bytes) {
      await request("POST", `/api/files/upload?${query({ path })}`, { type: "application/octet-stream", data: bytes as Uint8Array<ArrayBuffer> });
    },
  };
}
