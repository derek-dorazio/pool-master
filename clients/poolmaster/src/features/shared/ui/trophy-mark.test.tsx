import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TrophyMark } from "./trophy-mark";

describe("TrophyMark", () => {
  it("marks the trophy gold while its team is still in, hidden from screen readers since the words beside it say the same", () => {
    render(<TrophyMark />);
    const svg = screen.getByTestId("trophy-mark");

    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("data-metal", "gold");
    expect(svg).not.toHaveAttribute("data-out");
  });

  it("marks the trophy out once its team is out", () => {
    render(<TrophyMark isOut />);
    const svg = screen.getByTestId("trophy-mark");

    expect(svg).toHaveAttribute("data-out", "true");
    expect(svg).not.toHaveAttribute("data-metal");
    expect(svg).toHaveAttribute("data-out", "true");
  });

  it("draws a 2nd place trophy silver and a 3rd place one bronze", () => {
    render(
      <>
        <TrophyMark metal="silver" />
        <TrophyMark metal="bronze" />
      </>,
    );
    const [silver, bronze] = screen.getAllByTestId("trophy-mark");

    expect(silver).toHaveAttribute("data-metal", "silver");
    expect(silver).toHaveAttribute("data-metal", "silver");
    expect(bronze).toHaveAttribute("data-metal", "bronze");
    expect(bronze).toHaveAttribute("data-metal", "bronze");
  });
});
