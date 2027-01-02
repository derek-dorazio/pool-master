import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { actionOf } from "./action-of";
import { ExpandableRow } from "./expandable-row";
import { ExpandableRows } from "./expandable-rows";
import { SectionRow, SectionRows } from "./section-card";

const NAMES = ["Ann", "Bo", "Cy"];
const START = actionOf.opens({ label: "Start entry", opens: vi.fn() });

/** Entries whose rows open on their picks; `mine` have a button of their own beside what opens them. */
function Entries({ mine = NAMES, names, picks = ["Scheffler", "McIlroy"] }: { mine?: readonly string[]; names: readonly string[]; picks?: readonly string[] }) {
  return (
    <MemoryRouter>
      <input aria-label="Elsewhere" />
      <ExpandableRows empty={{ action: START, title: "No entries yet" }} testId="entries">
        {names.map((name) => (
          <ExpandableRow actions={mine.includes(name) ? [actionOf.opens({ label: `Withdraw ${name}`, opens: vi.fn() })] : []} defaultOpen key={name} label={`Picks for ${name}`} summary={name}>
            <SectionRows>{picks.map((pick) => <SectionRow aside={<button type="button">{`${name}: ${pick}`}</button>} key={pick} name={pick} />)}</SectionRows>
            <ExpandableRow label={`Bonus for ${name}`} summary="Bonus">None</ExpandableRow>
          </ExpandableRow>
        ))}
      </ExpandableRows>
    </MemoryRouter>
  );
}

const button = (name: string) => screen.getByRole("button", { name });

describe("ExpandableRows, the keyboard's place when a row's own action takes it away", () => {
  it.each([
    ["Ann", "Bo", "the next row"],
    ["Cy", "Bo", "the row before, for the last one"],
  ])("after %s goes it is on %s, %s, and not on what a row has open", (gone, nearest) => {
    const { rerender } = render(<Entries names={NAMES} />);
    button(`Withdraw ${gone}`).focus();

    rerender(<Entries names={NAMES.filter((name) => name !== gone)} />);

    expect(button(`Picks for ${nearest}`)).toHaveFocus();
  });

  it("is on the empty words, not their button, once the last row goes, and the button is the next stop", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Entries names={["Ann"]} />);
    button("Withdraw Ann").focus();

    rerender(<Entries names={[]} />);

    const empty = screen.getByTestId("entries-empty");
    expect(empty).toHaveFocus();
    expect(empty).toHaveTextContent("No entries yet");
    await user.tab();
    expect(button("Start entry")).toHaveFocus();
  });

  it("is left alone when the person had moved on before the row went", () => {
    const { rerender } = render(<Entries names={NAMES} />);
    button("Withdraw Ann").focus();
    screen.getByRole("textbox", { name: "Elsewhere" }).focus();

    rerender(<Entries names={[]} />);

    expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveFocus();
  });

  it("stays inside an open row when one of the rows drawn in it goes", () => {
    const { rerender } = render(<Entries names={NAMES} />);
    button("Bo: Scheffler").focus();

    rerender(<Entries names={NAMES} picks={["McIlroy"]} />);

    expect(button("Bo: McIlroy")).toHaveFocus();
  });
});

describe("ExpandableRow outside a list that can lose rows", () => {
  it("moves the keyboard nowhere when it goes", () => {
    function One() {
      const [isShown, setIsShown] = useState(true);
      return (
        <>
          {isShown ? <ExpandableRow label="Question one" summary="One">Answer one</ExpandableRow> : null}
          <ExpandableRow label="Question two" summary="Two">Answer two</ExpandableRow>
          <input aria-label="Hide" onChange={() => setIsShown(false)} />
        </>
      );
    }
    render(<One />);
    button("Question one").focus();

    fireEvent.change(screen.getByRole("textbox", { name: "Hide" }), { target: { value: "x" } });

    expect(document.body).toHaveFocus();
  });
});
