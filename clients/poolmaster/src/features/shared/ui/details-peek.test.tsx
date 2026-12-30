import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DetailsPeek, PeekCard } from "./details-peek";
import { DETAILS_PEEK_HOVER_DELAY_MS, HOVER_CLOSE_GRACE_MS } from "./popover-timing";

function drawPeek(onHoverStart = vi.fn()) {
  render(
    <MemoryRouter>
      <DetailsPeek label="About Incubus 1" onHoverStart={onHoverStart} testId="peek">
        <PeekCard
          facts={[{ label: "Owners", value: "Derek Dorazio, Sam Lee" }]}
          link={{ label: "Team page", testId: "peek-link", to: "/team/1" }}
          subtitle="Team · 2 owners"
          testId="peek-card"
          title="Incubus"
        />
      </DetailsPeek>
    </MemoryRouter>,
  );
  return { button: screen.getByRole("button", { name: "About Incubus 1" }), onHoverStart };
}

describe("DetailsPeek", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits a moment after a mouse arrives before showing the card, so passing over a list does not flash it", () => {
    vi.useFakeTimers();
    const { button, onHoverStart } = drawPeek();

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(onHoverStart).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("peek-card")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(DETAILS_PEEK_HOVER_DELAY_MS);
    });
    expect(screen.getByTestId("peek-card")).toBeInTheDocument();
  });

  it("never shows the card when the mouse leaves before the delay ends", () => {
    vi.useFakeTimers();
    const { button } = drawPeek();

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(DETAILS_PEEK_HOVER_DELAY_MS);
    });

    expect(screen.queryByTestId("peek-card")).not.toBeInTheDocument();
  });

  it("stays open when the mouse leaves the icon and arrives on the card a moment later, so its link can be reached", () => {
    vi.useFakeTimers();
    const { button, onHoverStart } = drawPeek();

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(DETAILS_PEEK_HOVER_DELAY_MS);
    });
    // The mouse leaves for somewhere outside the peek, as when it crosses a gap, then lands on the card.
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS - 1);
    });
    fireEvent.pointerEnter(screen.getByTestId("peek-card"), { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS + DETAILS_PEEK_HOVER_DELAY_MS);
    });

    expect(screen.getByTestId("peek-link")).toHaveAttribute("href", "/team/1");
    // Coming back is not a new arrival: no second read and no second wait.
    expect(onHoverStart).toHaveBeenCalledTimes(1);
  });

  it("closes once the mouse has been gone from the icon and the card for a moment", () => {
    vi.useFakeTimers();
    const { button } = drawPeek();

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(DETAILS_PEEK_HOVER_DELAY_MS);
    });
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS);
    });

    expect(screen.queryByTestId("peek-card")).not.toBeInTheDocument();
  });

  it("opens at once on a tap, with no mouse to wait for, and starts no hover read", () => {
    const { button, onHoverStart } = drawPeek();

    fireEvent.pointerEnter(button, { pointerType: "touch" });
    fireEvent.click(button);

    expect(screen.getByTestId("peek-card")).toBeInTheDocument();
    expect(onHoverStart).not.toHaveBeenCalled();
  });

  it("keeps a tapped-open card open when focus moves onto its link, and closes when focus leaves it", () => {
    const { button } = drawPeek();

    fireEvent.click(button);
    fireEvent.blur(button, { relatedTarget: screen.getByTestId("peek-link") });
    expect(screen.getByTestId("peek-card")).toBeInTheDocument();

    fireEvent.blur(button, { relatedTarget: document.body });
    expect(screen.queryByTestId("peek-card")).not.toBeInTheDocument();
  });
});

describe("PeekCard", () => {
  it("makes a value itself the way in when its trigger is text, opening its card on a tap", () => {
    render(
      <DetailsPeek icon="22" label="G2 stats for Jayson Tatum" testId="score" trigger="text">
        <PeekCard facts={[{ label: "Points", value: "19" }]} title="G2 · Jayson Tatum" />
      </DetailsPeek>,
    );
    const button = screen.getByTestId("score");

    expect(button).toHaveTextContent("22");
    expect(button).not.toHaveClass("size-9");
    fireEvent.click(button);
    expect(screen.getByTestId("score-callout")).toHaveTextContent("G2 · Jayson Tatum");
    expect(screen.getByTestId("score-callout")).toHaveTextContent("Points19");
  });

  it("makes a whole board cell the way in when its trigger is cell, opening its card on a tap", () => {
    render(
      <DetailsPeek icon="BH" label="Row 1, column 1: Big Hitters" testId="box" trigger="cell">
        <PeekCard facts={[{ label: "Numbers", value: "Chiefs 7 · Eagles 3" }]} title="Big Hitters" />
      </DetailsPeek>,
    );
    const button = screen.getByTestId("box");

    expect(button).toHaveTextContent("BH");
    expect(button).toHaveClass("size-full");
    fireEvent.click(button);
    expect(screen.getByTestId("box-callout")).toHaveTextContent("Big Hitters");
    expect(screen.getByTestId("box-callout")).toHaveTextContent("Chiefs 7 · Eagles 3");
  });

  it("draws a card with no facts as its name alone, with no empty fact list or rule under it", () => {
    render(
      <DetailsPeek label="Row 1, column 1: Big Hitters" testId="box" trigger="cell">
        <PeekCard facts={[]} testId="peek-card" title="Big Hitters" />
      </DetailsPeek>,
    );
    fireEvent.click(screen.getByTestId("box"));

    expect(screen.getByTestId("peek-card")).toHaveTextContent(/^Big Hitters$/);
    expect(within(screen.getByTestId("peek-card")).queryByRole("term")).not.toBeInTheDocument();
  });

  it("shows the thing's name, its subtitle, each fact by its label, and the link on", () => {
    drawPeek();
    fireEvent.click(screen.getByRole("button", { name: "About Incubus 1" }));

    const card = screen.getByTestId("peek-card");
    expect(card).toHaveTextContent("Incubus");
    expect(card).toHaveTextContent("Team · 2 owners");
    expect(screen.getByRole("term")).toHaveTextContent("Owners");
    expect(screen.getByRole("definition")).toHaveTextContent("Derek Dorazio, Sam Lee");
    expect(screen.getByTestId("peek-link")).toHaveTextContent("Team page→");
  });

  it("leaves out the subtitle and link when it has none", () => {
    render(<PeekCard facts={[{ label: "Tier", value: "1" }]} testId="card" title="Scottie Scheffler" />);

    expect(screen.getByTestId("card")).toHaveTextContent("Scottie SchefflerTier1");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
  it("lists the names it is about, in order, in an area of the card that scrolls when they are many", () => {
    render(<PeekCard facts={[]} names={["Boston Celtics", "Miami Heat", "New York Knicks"]} testId="card" title="3 teams" />);

    expect(screen.getByTestId("card")).toHaveTextContent("3 teamsBoston Celtics, Miami Heat, New York Knicks");
    expect(screen.getByText("Boston Celtics, Miami Heat, New York Knicks")).toHaveClass("overflow-y-auto");
  });
});
