import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ProviderInfo } from "../api/types.ts";
import { ProviderSelect } from "./ProviderSelect.tsx";

const providers: ProviderInfo[] = [
  { id: "opencode", installed: true, requiresModel: true, model: null },
  { id: "claude", installed: true, requiresModel: false, model: null },
  { id: "codex", installed: false, unavailableReason: "codex is not installed.", requiresModel: false, model: null },
];

function setup(props: Partial<Parameters<typeof ProviderSelect>[0]> = {}) {
  const onSelect = vi.fn();
  render(<ProviderSelect providers={providers} selected="claude" disabled={false} onSelect={onSelect} {...props} />);
  return { onSelect, group: screen.getByRole("radiogroup", { name: "Provider" }) };
}

describe("ProviderSelect", () => {
  it("lists opencode, claude and codex, with the selected one checked", () => {
    setup();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
  });

  it("marks an unavailable provider and gives the reason to assistive technology, but can still be chosen", async () => {
    const { onSelect } = setup();
    const codex = screen.getByRole("radio", { name: /codex/i });
    expect(codex).toHaveAccessibleDescription(/not installed/i);
    await userEvent.click(codex);
    expect(onSelect).toHaveBeenCalledWith("codex");
  });

  it("switches provider by click and by arrow keys, with only the selected one in the tab order", async () => {
    const { onSelect } = setup();
    expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    await userEvent.click(screen.getByRole("radio", { name: /opencode/i }));
    expect(onSelect).toHaveBeenLastCalledWith("opencode");
    screen.getByRole("radio", { name: /claude/i }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(onSelect).toHaveBeenLastCalledWith("codex");
    await userEvent.keyboard("{ArrowLeft}");
    expect(onSelect).toHaveBeenLastCalledWith("opencode");
  });

  it("does not switch while disabled, as during a running turn", async () => {
    const { onSelect } = setup({ disabled: true });
    await userEvent.click(screen.getByRole("radio", { name: /opencode/i }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getAllByRole("radio").every((radio) => radio.hasAttribute("disabled"))).toBe(true);
  });
});
