import { PodiumPlace } from "@poolmaster/contract";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WinnersBanner, type WinnersRow } from "./winners-banner";

const { FIRST, SECOND, THIRD } = PodiumPlace;

function row(name: string, podiumPlace: PodiumPlace | null, text: string): WinnersRow {
  return { id: name, name, podiumPlace, score: { kind: "text", text } };
}

const winner = row("Big Hitters", FIRST, "11 pts");
const second = row("Lakers 2", SECOND, "10 pts");
const third = row("Sharks 1", THIRD, "9 pts");
const fourth = row("Bears Den", null, "8 pts");

function renderRows(rows: WinnersRow[]) {
  render(<WinnersBanner kind="contest" rows={rows} testId="winners" />);
}

function metalOf(testId: string) {
  return within(screen.getByTestId(testId)).getByTestId("trophy-mark").getAttribute("data-metal");
}

/** The lines a place lists, in order. */
function linesOf(testId: string) {
  return within(screen.getByTestId(`${testId}-names`)).getAllByText(/./).map((line) => line.textContent);
}

describe("WinnersBanner", () => {
  it("is a Winners section with the gold winner and their score, then 2nd and 3rd with silver and bronze trophies, and nobody below", () => {
    renderRows([winner, second, third, fourth]);

    const banner = screen.getByRole("region", { name: "Winners" });
    expect(metalOf("winners-winner")).toBe("gold");
    expect(screen.getByTestId("winners-winner")).toHaveTextContent("WinnerBig Hitters11 pts");
    expect(metalOf("winners-silver")).toBe("silver");
    expect(screen.getByTestId("winners-silver")).toHaveTextContent("2ndLakers 210 pts");
    expect(metalOf("winners-bronze")).toBe("bronze");
    expect(screen.getByTestId("winners-bronze")).toHaveTextContent("3rdSharks 19 pts");
    expect(banner).not.toHaveTextContent("Bears Den");
    expect(screen.queryByTestId("winners-yours")).not.toBeInTheDocument();
  });

  it("shows both of a tie for 1st in gold, no 2nd, and the next entry as 3rd with the bronze trophy", () => {
    renderRows([winner, row("Lakers 2", FIRST, "11 pts"), third, fourth]);

    expect(screen.getByTestId("winners-winner")).toHaveTextContent("Tied for 1stBig HittersLakers 211 pts");
    expect(linesOf("winners-winner")).toEqual(["Big Hitters", "Lakers 2"]);
    expect(screen.queryByTestId("winners-silver")).not.toBeInTheDocument();
    expect(metalOf("winners-bronze")).toBe("bronze");
    expect(screen.getByTestId("winners-bronze")).toHaveTextContent("3rdSharks 19 pts");
  });

  it("shows both of a tie at 2nd in silver and no 3rd", () => {
    renderRows([winner, second, row("Sharks 1", SECOND, "10 pts"), fourth]);

    expect(screen.getByTestId("winners-silver")).toHaveTextContent("Tied for 2ndLakers 2Sharks 110 pts");
    expect(screen.queryByTestId("winners-bronze")).not.toBeInTheDocument();
  });

  it("shows both of a tie at 3rd in bronze, beside 2nd", () => {
    renderRows([winner, second, third, row("Bears Den", THIRD, "9 pts")]);

    expect(screen.getByTestId("winners-silver")).toHaveTextContent("2ndLakers 210 pts");
    expect(screen.getByTestId("winners-bronze")).toHaveTextContent("Tied for 3rdSharks 1Bears Den9 pts");
  });

  it("shows gold alone when three tie for 1st, and when one entry is all there is", () => {
    const { rerender } = render(
      <WinnersBanner kind="contest" rows={[winner, row("Lakers 2", FIRST, "11 pts"), row("Sharks 1", FIRST, "11 pts"), fourth]} testId="winners" />,
    );
    expect(linesOf("winners-winner")).toEqual(["Big Hitters", "Lakers 2", "Sharks 1"]);
    expect(screen.getAllByRole("group")).toHaveLength(1);

    rerender(<WinnersBanner kind="contest" rows={[winner]} testId="winners" />);
    expect(screen.getAllByRole("group")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Winner" })).toHaveTextContent("Big Hitters");
  });

  it("lists the first four of a bigger tie, then how many more", () => {
    renderRows(Array.from({ length: 20 }, (_, index) => row(`Team ${String(index + 1)}`, FIRST, "11 pts")));

    expect(linesOf("winners-winner")).toEqual(["Team 1", "Team 2", "Team 3", "Team 4", "and 16 more"]);
  });

  it("takes how many hold each place from the counts when it is given only the first rows", () => {
    render(<WinnersBanner firstRows={[winner, third]} kind="contest" placeCounts={{ [FIRST]: 9, [SECOND]: 0, [THIRD]: 1 }} testId="winners" />);

    expect(screen.getByRole("group", { name: "Tied for 1st" })).toBeInTheDocument();
    expect(linesOf("winners-winner")).toEqual(["Big Hitters", "and 8 more"]);
    expect(screen.getByRole("group", { name: "3rd" })).toHaveTextContent("Sharks 1");
  });

  it("shows each tied entry's own score when they differ, rather than choose one", () => {
    renderRows([winner, row("Lakers 2", FIRST, "12 pts")]);

    expect(linesOf("winners-winner")).toEqual(expect.arrayContaining(["Big Hitters", "11 pts", "Lakers 2", "12 pts"]));
    expect(screen.queryByTestId("winners-winner-score")).not.toBeInTheDocument();
  });

  it("draws nothing when nobody holds 1st", () => {
    const { container } = render(<WinnersBanner kind="contest" rows={[fourth]} testId="winners" yourFinish={{ rows: [{ id: "Bears Den", position: 4 }], entryCount: 4 }} />);

    expect(container).toBeEmptyDOMElement();
  });

  it.each(["championship", "cup"] as const)("calls the sole winner of a %s the Champion, and a tie the same as any board", (kind) => {
    const { rerender } = render(<WinnersBanner kind={kind} rows={[winner]} testId="winners" />);
    expect(screen.getByRole("group", { name: "Champion" })).toHaveTextContent("Big Hitters");

    rerender(<WinnersBanner kind={kind} rows={[winner, row("Lakers 2", FIRST, "11 pts")]} testId="winners" />);
    expect(screen.getByRole("group", { name: "Tied for 1st" })).toHaveTextContent("Lakers 2");
  });

  it("shows a long 2nd or 3rd place name in full, with the score on its own line under it", () => {
    renderRows([
      winner,
      { ...second, name: "The Commissioner's Office of Champions" },
      { ...third, name: "The Sunday Afternoon Scaries" },
      row("Sharks 1", THIRD, "9 pts"),
    ]);

    expect(linesOf("winners-silver")).toEqual(["The Commissioner's Office of Champions"]);
    expect(screen.getByTestId("winners-silver-score")).toHaveTextContent(/^10 pts$/);
    expect(linesOf("winners-bronze")).toEqual(["The Sunday Afternoon Scaries", "Sharks 1"]);
    expect(screen.getByTestId("winners-bronze-score")).toHaveTextContent(/^9 pts$/);
  });

  it("says every finish of the viewer's own entries on one line, leaving out an entry never placed", () => {
    render(
      <WinnersBanner
        kind="contest"
        rows={[winner, second, third]}
        testId="winners"
        yourFinish={{ rows: [{ id: "a", position: 3 }, { id: "b", position: 5 }, { id: "c", position: 11 }, { id: "d", position: null }], entryCount: 14 }}
      />,
    );

    expect(screen.getByTestId("winners-yours")).toHaveTextContent("You finished 3rd, 5th, and 11th of 14");
  });

  it("has no finish line when none of the viewer's entries was placed", () => {
    render(<WinnersBanner kind="contest" rows={[winner]} testId="winners" yourFinish={{ rows: [{ id: "d", position: null }], entryCount: 14 }} />);

    expect(screen.queryByTestId("winners-yours")).not.toBeInTheDocument();
  });
});
