import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Input } from "./form-field";
import { FormModal } from "./modal-templates";

// Its own file: user-event's setup takes over the clipboard, which the read-only modal's copy test sets itself.
describe("FormModal saves on Enter", () => {
  it("saves a form modal when Enter is pressed in one of its fields, once, as Save does", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <FormModal onCancel={vi.fn()} onOpenChange={vi.fn()} onSave={onSave} open saveLabel="Save" title="Rename">
        <Input aria-label="Name" />
        <Input aria-label="Nickname" />
      </FormModal>,
    );

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Big Dawgs{Enter}");
    expect(onSave).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it("does not save a form modal on Enter while its Save is refused or still running", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const { rerender } = render(
      <FormModal canSave={false} onCancel={vi.fn()} onOpenChange={vi.fn()} onSave={onSave} open saveLabel="Save" title="Rename">
        <Input aria-label="Name" />
      </FormModal>,
    );

    await user.type(screen.getByRole("textbox", { name: "Name" }), "x{Enter}");
    rerender(
      <FormModal isPending onCancel={vi.fn()} onOpenChange={vi.fn()} onSave={onSave} open saveLabel="Save" title="Rename">
        <Input aria-label="Name" />
      </FormModal>,
    );
    await user.type(screen.getByRole("textbox", { name: "Name" }), "{Enter}");

    expect(onSave).not.toHaveBeenCalled();
  });
});
