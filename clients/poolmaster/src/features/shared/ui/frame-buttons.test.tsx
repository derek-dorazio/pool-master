import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CancelButton, CloseButton, RetryButton, SaveButton } from "./frame-buttons";

describe("the buttons a frame places", () => {
  it("each says its own word with no label given: Save, Cancel, Close and Try again", () => {
    render(<><SaveButton /><CancelButton /><CloseButton /><RetryButton /></>);

    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Save", "Cancel", "Close", "Try again"]);
  });

  it("takes another word where the place needs one, and keeps its variant", () => {
    render(<SaveButton label="Join league" />);

    expect(screen.getByRole("button", { name: "Join league" })).toHaveAttribute("data-variant", "primary");
  });

  it("Save held busy as its form's submit button does not submit the form", () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(<form onSubmit={onSubmit}><SaveButton busy type="submit" /></form>);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Save held busy by its frame shows the spinner before its word and takes no press", () => {
    const onClick = vi.fn();
    render(<SaveButton busy onClick={onClick} />);

    const save = screen.getByRole("button", { name: "Save" });
    fireEvent.click(save);

    expect(save).toHaveAttribute("aria-busy", "true");
    expect(within(save).getByTestId("button-busy-spinner")).toBeInTheDocument();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("Save that confirms something destructive is a danger action", () => {
    render(<SaveButton label="Withdraw" tone="danger" />);

    expect(screen.getByRole("button", { name: "Withdraw" })).toHaveAttribute("data-variant", "danger");
  });

  it("Try again at the end of an error line is the quiet text form, and a boxed button anywhere else", () => {
    render(<><RetryButton inLine label="in line" /><RetryButton label="boxed" /></>);

    expect(screen.getByRole("button", { name: "in line" })).toHaveAttribute("data-variant", "link");
    expect(screen.getByRole("button", { name: "boxed" })).toHaveAttribute("data-variant", "secondary");
  });
});
