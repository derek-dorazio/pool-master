import { ContestStatus, PickOutcome } from "@poolmaster/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { DisplayPreferencesContext } from "./display-preferences";
import { FactValue, type Fact } from "./fact-kinds";
import { LinedUpDates } from "./lined-up-dates";

/** The parts of the fact that stay on one line, however narrow the place it stands in. */
function unbrokenPartsOf(fact: Fact) {
  const { unmount } = render(<MemoryRouter><FactValue fact={fact} /></MemoryRouter>);
  const parts = screen.queryAllByText(/^/, { selector: "[data-unbroken]" }).map(({ textContent }) => textContent);
  unmount();
  return parts;
}

/** The fact as a member in US Eastern reads it. */
function textOf(fact: Fact, isLinedUp = false) {
  const { container, unmount } = render(
    <DisplayPreferencesContext.Provider value={{ timeZone: "America/New_York", locale: "en-US", hour12: undefined }}>
      <MemoryRouter>
        <LinedUpDates.Provider value={isLinedUp}><FactValue fact={fact} /></LinedUpDates.Provider>
      </MemoryRouter>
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

  it("counts down from the API's clock after its words, and writes nothing, words included, once the time has passed or before the API has answered", () => {
    const until = "2027-04-08T12:35:30.000Z";
    const answered = (answeredAt: string) => ({ answeredAt, receivedAt: Date.now() });
    const fact = { kind: "timeUntil", label: "Entries close in", until } as const;
    expect(textOf({ ...fact, asOf: answered("2027-04-05T22:35:00.000Z") })).toMatch(/^Entries close in 2d 14h/);
    expect(textOf({ ...fact, asOf: answered("2027-04-08T12:35:30.000Z") })).toBe("");
    expect(textOf({ ...fact, asOf: null })).toBe("");
  });

  it("writes a labelled date with its day and time, unless it says to show only the month", () => {
    const value = "2027-02-01T02:00:00.000Z";

    expect(textOf({ kind: "labelledDate", label: "Entries close", value })).toBe("Entries close Jan 31, 2027, 9:00 PM EST");
    expect(textOf({ kind: "labelledDate", label: "Entries close", shows: "dayAndTime", value })).toBe("Entries close Jan 31, 2027, 9:00 PM EST");
  });

  it("writes only the month and year of a labelled date in the member's zone, so a late-night date keeps its own month", () => {
    expect(textOf({ kind: "labelledDate", label: "Member since", shows: "month", value: "2027-02-01T02:00:00.000Z" })).toBe("Member since Jan 2027");
  });

  it("writes a yes or no, and nothing while it is unknown", () => {
    expect(textOf({ kind: "boolean", value: true })).toBe("Yes");
    expect(textOf({ kind: "boolean", value: false })).toBe("No");
    expect(textOf({ kind: "boolean", value: null })).toBe("");
  });

  it("writes a date in the member's zone, with the time only where it is asked for, and its own words for none", () => {
    expect(textOf({ kind: "date", value: "2027-03-06T02:04:00.000Z" })).toBe("Mar 5, 2027");
    expect(textOf({ kind: "datetime", value: "2027-03-06T02:04:00.000Z" })).toMatch(/^Mar 5, 2027, 9:04\sPM EST$/);
    expect(textOf({ kind: "date", blank: "Never", value: null })).toBe("Never");
  });

  it("writes a date's day and time as the labelled date beside it does, and pads both only in a grid, in a name's line under it too", () => {
    const value = "2027-03-06T02:04:00.000Z";
    expect(`Closes ${textOf({ kind: "datetime", value })}`).toBe(textOf({ kind: "labelledDate", label: "Closes", value }));

    const named: Fact = { kind: "name", name: "Spring Cup, ", detail: { kind: "date", value } };
    expect(textOf(named)).toBe("Spring Cup, Mar 5, 2027");
    expect(textOf(named, true)).toBe("Spring Cup, Mar 05, 2027");
  });

  it("writes a range's open end as …, and its own words when both ends are open", () => {
    expect(textOf({ kind: "dateRange", value: { start: "2027-03-05", end: null } })).toBe("Mar 5, 2027 – …");
    expect(textOf({ kind: "dateRange", blank: "Any time", value: { start: null, end: null } })).toBe("Any time");
  });

  it.each<[string, Fact, string[]]>([
    ["a date", { kind: "date", value: "2027-03-05" }, ["Mar 5, 2027"]],
    ["a date in the line under a name", { kind: "name", name: "Sam Rivera", detail: { kind: "date", value: "2027-03-05" } }, ["Mar 5, 2027"]],
    ["the date after its label, not the label", { kind: "labelledDate", label: "Member since", shows: "month", value: "2027-03-05T12:00:00.000Z" }, ["Mar 2027"]],
    ["each end of a range, not the range", { kind: "dateRange", value: { start: "2027-03-05", end: "2027-04-09" } }, ["Mar 5, 2027", "Apr 9, 2027"]],
    ["a figure", { kind: "figure", text: "1,204 pts" }, ["1,204 pts"]],
  ])("keeps %s on one line", (_what, fact, parts) => {
    expect(unbrokenPartsOf(fact)).toEqual(parts);
  });

  it("lets words wrap, in a text, in the line under a name and in the words for no date", () => {
    expect(unbrokenPartsOf({ kind: "text", text: "Email not sent. Copy the link to share it." })).toEqual([]);
    expect(unbrokenPartsOf({ kind: "name", name: "Sam Rivera", detail: { kind: "text", text: "Sent by the commissioner" } })).toEqual([]);
    expect(unbrokenPartsOf({ kind: "date", blank: "No end date yet", value: null })).toEqual([]);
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

  it.each([
    [2, "▲2", "Up 2 places"],
    [-1, "▼1", "Down 1 place"],
    [0, "–", "No change"],
    [null, "–", "No movement yet"],
  ])("draws a movement of %s as %s, which a screen reader does not hear, and says \"%s\" to it instead", (places, mark, words) => {
    render(<FactValue fact={{ kind: "movement", places }} />);

    expect(screen.getByText(mark)).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText(words)).toHaveClass("sr-only");
  });

  it("colours a movement down as danger, up as ordinary text and no change muted", () => {
    render(<>{[-1, 2, 0].map((places) => <FactValue fact={{ kind: "movement", places }} key={places} testId={`moved-${places}`} />)}</>);

    expect(screen.getByTestId("moved--1")).toHaveAttribute("data-tone", "danger");
    expect(screen.getByTestId("moved-2")).toHaveAttribute("data-tone", "default");
    expect(screen.getByTestId("moved-0")).toHaveAttribute("data-tone", "muted");
  });

  it("draws a team without a seed as its name alone, and a dash for no team", () => {
    expect(textOf({ kind: "team", name: "Duke" })).toBe("Duke");
    expect(textOf({ kind: "team", name: null })).toBe("—");
  });

  it("draws a name that links, with its line and mark", () => {
    render(<MemoryRouter><FactValue fact={{ kind: "name", detail: { kind: "text", text: "Bandits" }, isMine: true, name: "Chip Shots", to: "/entries/1" }} testId="name" /></MemoryRouter>);

    expect(screen.getByRole("link", { name: "Chip Shots" })).toHaveAttribute("href", "/entries/1");
    expect(screen.getByTestId("name-detail")).toHaveTextContent("Bandits");
    expect(screen.getByText("Yours")).toBeInTheDocument();
  });
});
