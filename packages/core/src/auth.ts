import { AUTH_MODES } from "./ports.ts";
import type { AuthMode, CredentialSlot, ProviderId, Result } from "./ports.ts";

export const DEFAULT_AUTH_MODE: AuthMode = "account";

export const parseAuthMode = (value: unknown): AuthMode | null => (AUTH_MODES as readonly unknown[]).includes(value) ? (value as AuthMode) : null;

/** The mode in effect for a provider: what the project stored, or `account`. */
export const authModeOf = (modes: Partial<Record<ProviderId, AuthMode>>, provider: ProviderId): AuthMode => modes[provider] ?? DEFAULT_AUTH_MODE;

/** The model vendors whose key opencode can be given. Each has its own slot, so a key never reaches another vendor. */
export const OPENCODE_API_VENDORS = ["openai", "anthropic", "google", "openrouter", "groq", "xai", "mistral", "deepseek", "opencode"] as const;

export type SlotError = { code: "vendor_required" | "vendor_unsupported" | "mode_unsupported"; message: string };

/** The slot a provider's key lives in; for opencode it depends on the vendor in the model name (`vendor/model`). */
export function credentialSlot(provider: string, model: string | null): Result<CredentialSlot, SlotError> {
  if (provider === "claude" || provider === "codex") return { ok: true, value: provider };
  if (provider !== "opencode") return { ok: false, error: { code: "mode_unsupported", message: `${provider} signs in with its account only.` } };
  const vendor = model?.includes("/") === true ? model.slice(0, model.indexOf("/")) : "";
  if (vendor === "") return { ok: false, error: { code: "vendor_required", message: "Choose an opencode model written as provider/model, so Caztor knows which key to use." } };
  if (!(OPENCODE_API_VENDORS as readonly string[]).includes(vendor)) {
    return { ok: false, error: { code: "vendor_unsupported", message: `Caztor cannot pass an API key for the provider ${vendor}. Sign in through opencode instead.` } };
  }
  return { ok: true, value: `opencode:${vendor}` };
}

/** A slot name that is one of the known ones, or null. Anything else is never used as a key in the store. */
export function parseCredentialSlot(value: string): CredentialSlot | null {
  if (value === "claude" || value === "codex") return value;
  if (value.startsWith("opencode:") && (OPENCODE_API_VENDORS as readonly string[]).includes(value.slice("opencode:".length))) return value;
  return null;
}

export const API_KEY_MAX_LENGTH = 512;
const API_KEY_SHAPE = /^[!-~]+$/;

/** A key to store: 1 to 512 printable ASCII characters without whitespace. The message never repeats the key. */
export function parseApiKey(value: unknown): Result<string, { message: string }> {
  if (typeof value !== "string" || value === "") return { ok: false, error: { message: "Enter an API key." } };
  if (value.length > API_KEY_MAX_LENGTH) return { ok: false, error: { message: `The key is too long (the limit is ${API_KEY_MAX_LENGTH} characters).` } };
  if (!API_KEY_SHAPE.test(value)) return { ok: false, error: { message: "A key can use only printable ASCII characters, without spaces." } };
  return { ok: true, value };
}

/** Shorter keys show nothing: four characters of a short key would be too large a part of it. */
const LAST4_MIN_KEY_LENGTH = 12;
export const lastFour = (key: string): string | undefined => (key.length >= LAST4_MIN_KEY_LENGTH ? key.slice(-4) : undefined);

const LOGIN_HINTS: Readonly<Record<ProviderId, string>> = {
  claude: "Sign in with your Claude account: run `claude`, then `/login`.",
  opencode: "Sign in with opencode: run `opencode providers login`.",
  codex: "Sign in with Codex: run `codex login`.",
  antigravity: "Sign in with Antigravity: run `agy` and follow the sign-in prompts.",
};

/** What the user does in a terminal to sign in to the provider's CLI. */
export const loginHintOf = (provider: ProviderId): string => LOGIN_HINTS[provider];

/** Every credential slot a provider can use. */
export const providerSlots = (provider: ProviderId): CredentialSlot[] =>
  provider === "opencode" ? OPENCODE_API_VENDORS.map((vendor) => `opencode:${vendor}`) : provider === "antigravity" ? [] : [provider];
