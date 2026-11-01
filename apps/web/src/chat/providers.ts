import type { ProviderId } from "@caztor/core";
import antigravityLogo from "../assets/providers/antigravity.svg?no-inline";
import claudeLogo from "../assets/providers/claude.svg?no-inline";
import codexLogo from "../assets/providers/codex.svg?no-inline";
import opencodeLogoDark from "../assets/providers/opencode-logo-dark.svg?no-inline";
import opencodeLogoLight from "../assets/providers/opencode-logo-light.svg?no-inline";

export interface ProviderMeta {
  id: ProviderId;
  /** The name shown as text only when the logo is missing or fails to load. */
  name: string;
  /** The command the user installs. */
  command: string;
  /**
   * The vendor's official logo, shipped unmodified (see NOTICE.md). `dark` is the variant for dark color schemes.
   * Null when no official asset could be obtained: the name is shown as text instead. Codex has no logo of its own: it
   * shows the OpenAI mark.
   */
  logo: { light: string; dark?: string } | null;
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
  opencode: { id: "opencode", name: "opencode", command: "opencode", logo: { light: opencodeLogoLight, dark: opencodeLogoDark } },
  claude: { id: "claude", name: "Claude Code", command: "claude", logo: { light: claudeLogo } },
  codex: { id: "codex", name: "Codex", command: "codex", logo: { light: codexLogo } },
  antigravity: { id: "antigravity", name: "Antigravity", command: "agy", logo: { light: antigravityLogo } },
};

/** The order the providers are listed in the selector. */
export const PROVIDER_ORDER: readonly ProviderId[] = ["opencode", "claude", "codex", "antigravity"];

/** Shown for as long as Antigravity is the active provider. */
export const ANTIGRAVITY_ISOLATION_NOTICE =
  "Partial isolation: your Antigravity settings, skills, agents and MCP servers in ~/.gemini may load, and your prompts and transcripts are stored there. Caztor stops a turn when another tool appears, but that tool may already have started.";
