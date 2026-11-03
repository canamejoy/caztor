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

  describe("the More providers dropdown", () => {
    const withPi: ProviderInfo[] = [...providers, { id: "antigravity", installed: true, requiresModel: false, model: null }, { id: "pi", installed: true, requiresModel: false, model: null }];
    const more = () => screen.getByRole("combobox", { name: "More providers" });

    it("keeps the four main providers as radios and offers Pi only in the dropdown", () => {
      setup({ providers: withPi });
      expect(screen.getAllByRole("radio").map((radio) => radio.textContent || radio.querySelector("img")?.getAttribute("alt"))).toEqual(["opencode", "Claude Code", "Codex", "Antigravity"]);
      expect(screen.queryByRole("radio", { name: /pi/i })).toBeNull();
      expect(more()).toHaveValue("");
      expect(screen.getByRole("option", { name: "Pi" })).toBeInTheDocument();
    });

    it("chooses Pi from the dropdown", async () => {
      const { onSelect } = setup({ providers: withPi });
      await userEvent.selectOptions(more(), "pi");
      expect(onSelect).toHaveBeenCalledWith("pi");
    });

    it("shows Pi as selected while it is active, and leaves no radio checked, with the first radio still reachable", () => {
      setup({ providers: withPi, selected: "pi" });
      expect(more()).toHaveValue("pi");
      expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "false"]);
      expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1"]);
    });

    it("is reached with the keyboard, and the arrow keys cycle only the main providers", async () => {
      const { onSelect } = setup({ providers: withPi, selected: "antigravity" });
      screen.getByRole("radio", { name: "Antigravity" }).focus();
      await userEvent.keyboard("{ArrowRight}");
      expect(onSelect).toHaveBeenLastCalledWith("opencode");
      screen.getByRole("radio", { name: "Antigravity" }).focus();
      await userEvent.tab();
      expect(more()).toHaveFocus();
      await userEvent.selectOptions(more(), "pi");
      expect(onSelect).toHaveBeenLastCalledWith("pi");
    });

    it("names an unavailable extra provider, and is disabled during a turn", () => {
      setup({ providers: [...providers, { id: "pi", installed: false, unavailableReason: "pi was not found on the PATH.", requiresModel: false, model: null }], disabled: true });
      expect(screen.getByRole("option", { name: "Pi (not available)" })).toBeInTheDocument();
      expect(more()).toBeDisabled();
    });

    it("is not shown when no extra provider is listed", () => {
      setup();
      expect(screen.queryByRole("combobox", { name: "More providers" })).toBeNull();
    });
  });
});
