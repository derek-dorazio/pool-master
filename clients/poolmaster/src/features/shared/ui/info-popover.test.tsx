import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InfoPopover } from "./info-popover";
import { HOVER_CLOSE_GRACE_MS } from "./popover-timing";

function drawPopover() {
  render(
    <InfoPopover icon={<span>i</span>} label="Entry status: Submitted" testId="status">
      <p>Entries close when the event starts</p>
    </InfoPopover>,
  );
  return screen.getByTestId("status");
}

describe("InfoPopover", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shifts the callout left so it ends inside the screen when its icon sits near the right edge", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ bottom: 120, left: window.innerWidth - 100 } as DOMRect);
    const button = drawPopover();

    fireEvent.click(button);

    // 288 wide from 100 short of the edge, inside a 16 gutter: 204 left of the icon.
    expect(screen.getByTestId("status-callout")).toHaveStyle({ left: `${window.innerWidth - 304}px`, top: "120px" });
  });

  it("leaves the callout under its icon when there is room", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ bottom: 40, left: 16 } as DOMRect);
    fireEvent.click(drawPopover());

    expect(screen.getByTestId("status-callout")).toHaveStyle({ left: "16px", top: "40px" });
  });

  it("is fixed to the screen, so a card that clips its overflow cannot cut it off, and follows its icon on scroll", () => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ bottom: 300, left: 16 } as DOMRect);
    fireEvent.click(drawPopover());
    const callout = screen.getByTestId("status-callout");
    expect(callout).toHaveClass("fixed");

    rect.mockReturnValue({ bottom: 180, left: 16 } as DOMRect);
    fireEvent.scroll(window);
    expect(callout).toHaveStyle({ top: "180px" });
  });

  it("names the button for what the callout is about and keeps the callout closed until asked", () => {
    const button = drawPopover();

    expect(button).toHaveAccessibleName("Entry status: Submitted");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("status-callout")).not.toBeInTheDocument();
  });

  it("opens the callout while a mouse hovers the icon and closes it a moment after the mouse leaves", () => {
    vi.useFakeTimers();
    const button = drawPopover();

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(screen.getByTestId("status-callout")).toHaveTextContent("Entries close when the event starts");

    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    expect(screen.getByTestId("status-callout")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS);
    });
    expect(screen.queryByTestId("status-callout")).not.toBeInTheDocument();
  });

  it("puts the space between the icon and the callout inside the callout, so a mouse crossing it never leaves", () => {
    fireEvent.click(drawPopover());

    const callout = screen.getByTestId("status-callout");
    expect(callout).toHaveClass("pt-2");
    expect(callout).not.toHaveClass("mt-2");
  });

  it("opens on a tap and closes on a second tap, since a phone's tap must not open and close it at once", () => {
    const button = drawPopover();

    fireEvent.pointerEnter(button, { pointerType: "touch" });
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("status-callout")).toBeInTheDocument();

    fireEvent.click(button);
    expect(screen.queryByTestId("status-callout")).not.toBeInTheDocument();
  });

  it("closes a tapped-open callout on a tap anywhere else on the page", () => {
    const button = drawPopover();

    fireEvent.click(button);
    fireEvent.pointerDown(screen.getByTestId("status-callout"));
    expect(screen.getByTestId("status-callout")).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("status-callout")).not.toBeInTheDocument();
  });

  it("draws a text trigger as the value itself, no taller than its line, and opens it on a tap like the icon", () => {
    render(
      <InfoPopover icon="22" label="Game 2 stats for Jayson Tatum" testId="score" trigger="text">
        <p>19 pts · 7 reb · 5 ast</p>
      </InfoPopover>,
    );
    const button = screen.getByTestId("score");

    expect(button).toHaveTextContent("22");
    expect(button).not.toHaveClass("size-9");
    fireEvent.click(button);
    expect(screen.getByTestId("score-callout")).toHaveTextContent("19 pts · 7 reb · 5 ast");
  });

  it("makes a whole board cell the button with a cell trigger, drawing no icon circle or underline, and opens it on a tap", () => {
    render(
      <InfoPopover icon="BH" label="Row 1, column 1: Big Hitters" testId="box" trigger="cell">
        <p>Big Hitters</p>
      </InfoPopover>,
    );
    const button = screen.getByTestId("box");

    expect(button).toHaveTextContent("BH");
    expect(button).toHaveClass("size-full");
    expect(button).not.toHaveClass("size-9");
    expect(button).not.toHaveClass("underline");
    fireEvent.click(button);
    expect(screen.getByTestId("box-callout")).toHaveTextContent("Big Hitters");
  });

  it("closes on Escape and when focus moves elsewhere", () => {
    const button = drawPopover();

    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByTestId("status-callout")).not.toBeInTheDocument();

    fireEvent.click(button);
    fireEvent.blur(button);
    expect(screen.queryByTestId("status-callout")).not.toBeInTheDocument();
  });

  describe("with a button inside the callout", () => {
    async function openWithFocusInside() {
      const user = userEvent.setup();
      render(
        <>
          <InfoPopover icon="i" label="About Duke" testId="about">
            <button type="button">Inside</button>
          </InfoPopover>
          <button type="button">Next choice</button>
        </>,
      );
      await user.tab();
      await user.keyboard("{Enter}");
      await user.tab();
      expect(screen.getByRole("button", { name: "Inside" })).toHaveFocus();
      return user;
    }

    it("closes on Escape from inside it and gives the focus back to its icon", async () => {
      const user = await openWithFocusInside();

      await user.keyboard("{Escape}");

      expect(screen.queryByTestId("about-callout")).not.toBeInTheDocument();
      expect(screen.getByTestId("about")).toHaveFocus();
    });

    it("closes when the focus moves on past it, leaving the focus on the next control", async () => {
      const user = await openWithFocusInside();

      await user.tab();

      expect(screen.getByRole("button", { name: "Next choice" })).toHaveFocus();
      expect(screen.queryByTestId("about-callout")).not.toBeInTheDocument();
    });
  });
});
