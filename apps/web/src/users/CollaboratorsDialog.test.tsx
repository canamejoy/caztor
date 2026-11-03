import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createFakeApi } from "../testing/fake-api.ts";
import { CollaboratorsDialog } from "./CollaboratorsDialog.tsx";

const ana = { id: "u-ana", name: "Ana", role: "collaborator" as const, createdAt: 0, sessions: 2, pendingInvites: 0 };

describe("CollaboratorsDialog", () => {
  it("lists collaborators with how many browsers are signed in", async () => {
    const fake = createFakeApi({ collaborators: [ana] });
    render(<CollaboratorsDialog api={fake.api} onClose={() => {}} />);
    const list = await screen.findByRole("list", { name: "Collaborators" });
    expect(within(list).getByText("Ana")).toBeInTheDocument();
    expect(within(list).getByText("Signed in on 2 browsers")).toBeInTheDocument();
  });

  it("says when nobody is invited yet", async () => {
    const fake = createFakeApi();
    render(<CollaboratorsDialog api={fake.api} onClose={() => {}} />);
    expect(await screen.findByText("Nobody is invited yet.")).toBeInTheDocument();
  });

  it("invites by name, shows the one-time link and copies it", async () => {
    const fake = createFakeApi();
    const copy = vi.fn(async () => {});
    render(<CollaboratorsDialog api={fake.api} onClose={() => {}} copy={copy} />);
    await screen.findByText("Nobody is invited yet.");
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Bo");
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    const link = await screen.findByRole("textbox", { name: "Invite link for Bo" });
    expect(link).toHaveValue("https://box.ts.net/invite/code1");
    expect(link).toHaveAttribute("readonly");
    expect(fake.calls).toContain("inviteCollaborator Bo");
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(copy).toHaveBeenCalledWith("https://box.ts.net/invite/code1");
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Collaborators" })).getByText("Invite not used yet")).toBeInTheDocument();
  });

  it("tells how to copy by hand when the browser refuses", async () => {
    const fake = createFakeApi();
    render(<CollaboratorsDialog api={fake.api} onClose={() => {}} copy={async () => Promise.reject(new Error("denied"))} />);
    await screen.findByText("Nobody is invited yet.");
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Bo");
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("Select the link and copy it.")).toBeInTheDocument();
  });

  it("shows why an invite was refused", async () => {
    const fake = createFakeApi({ inviteError: "Start Caztor with --public-name so collaborators can reach it." });
    render(<CollaboratorsDialog api={fake.api} onClose={() => {}} />);
    await screen.findByText("Nobody is invited yet.");
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Bo");
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("--public-name");
  });

  it("revokes a collaborator and lists again", async () => {
    const fake = createFakeApi({ collaborators: [ana] });
    render(<CollaboratorsDialog api={fake.api} onClose={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Revoke Ana" }));
    await waitFor(() => expect(fake.calls).toContain("revokeCollaborator u-ana"));
    expect(await screen.findByText("Nobody is invited yet.")).toBeInTheDocument();
  });

  it("closes", async () => {
    const onClose = vi.fn();
    render(<CollaboratorsDialog api={createFakeApi().api} onClose={onClose} />);
    await userEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });
});
