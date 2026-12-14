import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReadOnlyDetailModal } from "./modal-templates";

// The dialog frame is private to the dialog types, so it is tested through one of them.
describe("the shared dialog frame", () => {
  it("draws an accessible dialog named by its title, with its footer, and the close button closes it", async () => {
    const user = userEvent.setup();
    const handleCancel = vi.fn();

    render(
      <ReadOnlyDetailModal
        description="Invite new members."
        detailContent={<p>Invite link</p>}
        onCancel={handleCancel}
        onOpenChange={vi.fn()}
        open
        title="Invite Members"
      />,
    );

    expect(screen.getByRole("dialog", { name: "Invite Members" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close modal" }));

    expect(handleCancel).toHaveBeenCalledTimes(1);
  });

  it("announces its description as the dialog's accessible description", () => {
    render(
      <ReadOnlyDetailModal
        description="They will leave the league."
        onCancel={vi.fn()}
        onOpenChange={vi.fn()}
        open
        title="Remove owner"
      />,
    );

    expect(screen.getByRole("dialog", { name: "Remove owner" })).toHaveAccessibleDescription("They will leave the league.");
  });
});
