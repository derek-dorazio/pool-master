import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadOnlyDetailModal } from "./modal-templates";
import { SectionRow, SectionRows } from "./section-card";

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

  describe("handing the keyboard back after it closes", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function OpenedFromAButton() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)} type="button">Open details</button>
          <button type="button">Something else</button>
          <ReadOnlyDetailModal
            detailContent={<p>Invite link</p>}
            onCancel={() => setOpen(false)}
            onOpenChange={setOpen}
            open={open}
            title="Invite Members"
          />
        </>
      );
    }

    // The hand-back waits one frame, so the test holds the frame and runs it when it chooses.
    function holdFrames() {
      const held: FrameRequestCallback[] = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        held.push(callback);
        return held.length;
      });
      return () => act(() => held.splice(0).forEach((callback) => callback(0)));
    }

    it("returns the keyboard to the button that opened it", async () => {
      const user = userEvent.setup();
      const runFrames = holdFrames();
      render(<OpenedFromAButton />);

      await user.click(screen.getByRole("button", { name: "Open details" }));
      await user.click(screen.getByRole("button", { name: "Close modal" }));
      runFrames();

      expect(screen.getByRole("button", { name: "Open details" })).toHaveFocus();
    });

    it("leaves the keyboard where the person has moved it in the instant after closing", async () => {
      const user = userEvent.setup();
      const runFrames = holdFrames();
      render(<OpenedFromAButton />);

      await user.click(screen.getByRole("button", { name: "Open details" }));
      await user.click(screen.getByRole("button", { name: "Close modal" }));
      await user.click(screen.getByRole("button", { name: "Something else" }));
      runFrames();

      expect(screen.getByRole("button", { name: "Something else" })).toHaveFocus();
    });

    it("goes to the next row when the row it was opened from leaves between the close and the next frame", async () => {
      const user = userEvent.setup();
      const runFrames = holdFrames();
      function OpenedFromARow() {
        const [names, setNames] = useState(["Ann", "Bo", "Cy"]);
        const [open, setOpen] = useState(false);
        return (
          <MemoryRouter>
            <SectionRows>
              {names.map((name) => <SectionRow aside={<button onClick={() => setOpen(true)} type="button">{`Open ${name}`}</button>} key={name} name={name} />)}
            </SectionRows>
            <button onClick={() => setNames(["Ann", "Cy"])} type="button">Bo leaves</button>
            <ReadOnlyDetailModal detailContent={<p>Invite link</p>} onCancel={() => setOpen(false)} onOpenChange={setOpen} open={open} title="Bo" />
          </MemoryRouter>
        );
      }
      render(<OpenedFromARow />);

      await user.click(screen.getByRole("button", { name: "Open Bo" }));
      await user.click(screen.getByRole("button", { name: "Close modal" }));
      // The row leaves on its own, as a read coming back does: nobody presses anything.
      fireEvent.click(screen.getByRole("button", { name: "Bo leaves" }));
      expect(screen.queryByRole("button", { name: "Open Bo" })).not.toBeInTheDocument();
      runFrames();

      expect(screen.getByRole("button", { name: "Open Cy" })).toHaveFocus();
    });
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
