import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WinnersBanner, type WinnersPlace } from "./winners-banner";

const winner: WinnersPlace = { label: "Winner", metal: "gold", names: ["Big Hitters"], score: "11 pts" };
const second: WinnersPlace = { label: "2nd", metal: "silver", names: ["Lakers 2"], score: "10 pts" };
const third: WinnersPlace = { label: "3rd", metal: "bronze", names: ["Sharks 1"], score: "9 pts" };

describe("WinnersBanner", () => {
  it("is a Winners section with the gold winner and their score, then 2nd and 3rd with silver and bronze trophies", () => {
    render(<WinnersBanner runnersUp={[second, third]} testId="winners" winner={winner} yourFinish={null} />);

    const banner = screen.getByRole("region", { name: "Winners" });
    expect(within(screen.getByTestId("winners-winner")).getByTestId("trophy-mark")).toHaveAttribute("data-metal", "gold");
    expect(screen.getByTestId("winners-winner")).toHaveTextContent("WinnerBig Hitters11 pts");
    expect(within(screen.getByTestId("winners-silver")).getByTestId("trophy-mark")).toHaveAttribute("data-metal", "silver");
    expect(screen.getByTestId("winners-silver")).toHaveTextContent("2ndLakers 210 pts");
    expect(within(screen.getByTestId("winners-bronze")).getByTestId("trophy-mark")).toHaveAttribute("data-metal", "bronze");
    expect(within(banner).queryByTestId("winners-yours")).not.toBeInTheDocument();
  });

  it("shows a long 2nd or 3rd place name in full, one or several tied, with the score on its own line under it", () => {
    render(
      <WinnersBanner
        runnersUp={[
          { ...second, names: ["The Commissioner's Office of Champions"] },
          { ...third, label: "Tied for 3rd", names: ["The Sunday Afternoon Scaries", "Sharks 1"] },
        ]}
        testId="winners"
        winner={winner}
        yourFinish={null}
      />,
    );

    const secondNames = screen.getByTestId("winners-silver-names");
    expect(secondNames).toHaveTextContent(/^The Commissioner's Office of Champions$/);
    expect(secondNames).toHaveClass("break-words");
    expect(secondNames).not.toHaveClass("truncate");
    expect(screen.getByTestId("winners-silver-score")).toHaveTextContent(/^10 pts$/);
    expect(screen.getByText("Tied for 3rd")).toBeInTheDocument();
    expect(screen.getByTestId("winners-bronze-names")).toHaveTextContent(/^The Sunday Afternoon Scaries, Sharks 1$/);
    expect(screen.getByTestId("winners-bronze-score")).toHaveTextContent(/^9 pts$/);
  });

  it("shows only 3rd beside the winners when two tie for 1st", () => {
    render(<WinnersBanner runnersUp={[third]} testId="winners" winner={{ ...winner, label: "Tied for 1st", names: ["Big Hitters", "Lakers 2"] }} yourFinish={null} />);

    expect(screen.queryByTestId("winners-silver")).not.toBeInTheDocument();
    expect(screen.getByTestId("winners-bronze")).toHaveTextContent("3rdSharks 19 pts");
  });

  it("names everyone tied, and adds the viewer's finish on its own line when they entered", () => {
    render(
      <WinnersBanner
        runnersUp={[]}
        testId="winners"
        winner={{ ...winner, label: "Tied for 1st", names: ["Big Hitters", "Lakers 2"] }}
        yourFinish="You finished 5th of 14"
      />,
    );

    expect(screen.getByTestId("winners-winner-names")).toHaveTextContent("Big Hitters, Lakers 2");
    expect(screen.getByText("Tied for 1st")).toBeInTheDocument();
    expect(screen.getByTestId("winners-yours")).toHaveTextContent("You finished 5th of 14");
  });
});
