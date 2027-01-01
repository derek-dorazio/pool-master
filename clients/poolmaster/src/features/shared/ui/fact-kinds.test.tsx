import { ContestStatus, PickOutcome } from "@poolmaster/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { DisplayPreferencesContext } from "./display-preferences";
import { FactValue, type Fact } from "./fact-kinds";

/** The fact as a member in US Eastern reads it. */
function textOf(fact: Fact) {
  const { container, unmount } = render(
    <DisplayPreferencesContext.Provider value={{ timeZone: "America/New_York", locale: "en-US", hour12: undefined }}>
      <MemoryRouter><FactValue fact={fact} /></MemoryRouter>
    </DisplayPreferencesContext.Provider>,
  );
  const { textContent } = container;
  unmount();
  return textContent;
}

describe("FactValue, away from any table", () => {
  it("draws the (?) after words that take explaining, which opens the explanation and its one link", () => {
    render(
      <MemoryRouter>
        <FactValue
          fact={{ kind: "text", text: "Tiered", help: { label: "How Tiered works", learnMore: { label: "How to Play", to: "/how-to-play" }, testId: "how", text: "Pick from each tier." } }}
          testId="kind"
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("kind")).toHaveTextContent(/^Tiered$/);
    fireEvent.click(screen.getByRole("button", { name: "How Tiered works" }));
    expect(screen.getByText("Pick from each tier.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /How to Play/ })).toHaveAttribute("href", "/how-to-play");
  });

  it("writes a yes or no, and nothing while it is unknown", () => {
    expect(textOf({ kind: "boolean", value: true })).toBe("Yes");
    expect(textOf({ kind: "boolean", value: false })).toBe("No");
    expect(textOf({ kind: "boolean", value: null })).toBe("");
  });

  it("writes a date in the member's zone, with the time only where it is asked for, and its own words for none", () => {
    expect(textOf({ kind: "date", value: "2027-03-06T02:04:00.000Z" })).toBe("Mar 05, 2027");
    expect(textOf({ kind: "datetime", value: "2027-03-06T02:04:00.000Z" })).toMatch(/^Mar 05, 2027, 09:04\sPM$/);
    expect(textOf({ kind: "date", blank: "Never", value: null })).toBe("Never");
  });

  it("writes a range's open end as …, and its own words when both ends are open", () => {
    expect(textOf({ kind: "dateRange", value: { start: "2027-03-05", end: null } })).toBe("Mar 05, 2027 – …");
    expect(textOf({ kind: "dateRange", blank: "Any time", value: { start: null, end: null } })).toBe("Any time");
  });

  it("draws a status in its display words, and nothing for none", () => {
    expect(textOf({ kind: "status", enumName: "ContestStatus", value: ContestStatus.COMPLETED })).toBe("Final");
    expect(textOf({ kind: "status", enumName: "ContestStatus", value: null })).toBe("");
  });

  it.each([
    [PickOutcome.PENDING, "none"],
    [PickOutcome.CORRECT, "right"],
    [PickOutcome.PUSH, "none"],
    [PickOutcome.BUSTED, "wrong"],
  ])("marks a picked team whose outcome is %s as %s", (outcome, mark) => {
    render(<FactValue fact={{ kind: "team", name: "Duke", outcome, seed: 1 }} testId="team" />);

    expect(screen.getByTestId("team")).toHaveTextContent("1Duke");
    expect(screen.getByTestId("team")).toHaveAttribute("data-mark", mark);
  });

  it("draws a team without a seed as its name alone, and a dash for no team", () => {
    expect(textOf({ kind: "team", name: "Duke" })).toBe("Duke");
    expect(textOf({ kind: "team", name: null })).toBe("—");
  });

  it("draws a name that links, with its line and mark, and wraps it unless told one line", () => {
    render(<MemoryRouter><FactValue fact={{ kind: "name", detail: { kind: "text", text: "Bandits" }, isMine: true, name: "Chip Shots", to: "/entries/1" }} testId="name" /></MemoryRouter>);

    expect(screen.getByRole("link", { name: "Chip Shots" })).toHaveAttribute("href", "/entries/1");
    expect(screen.getByTestId("name")).not.toHaveClass("truncate");
    expect(screen.getByTestId("name-detail")).toHaveTextContent("Bandits");
    expect(screen.getByText("Yours")).toBeInTheDocument();
  });

  it("gives a name that opens a page 44px to tap on a phone, unless its whole row is that link", () => {
    const fact = { kind: "name", name: "Chip Shots", to: "/entries/1" } as const;
    render(
      <MemoryRouter>
        <FactValue fact={fact} testId="own" />
        <FactValue fact={fact} linkProps={{ "data-row-link": "" }} testId="row" />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("own")).toHaveClass("max-sm:-my-3.5", "max-sm:py-3.5");
    expect(screen.getByTestId("row")).not.toHaveClass("max-sm:py-3.5");
  });
});
