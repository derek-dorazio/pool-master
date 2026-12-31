import { UserStatus } from "@poolmaster/contract";
import { enumLabel } from "@poolmaster/contract/display-strings";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Award } from "lucide-react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { resizeAll } from "@/test/resize-observer";
import { rowValueOf } from "./row-value";
import { SectionBody, SectionCard, SectionEmpty, SectionNote, SectionRow, SectionRows, SectionStack, SectionTitle } from "./section-card";
import { SectionFooterLink } from "./section-footer-link";
import type { QueryLike } from "./use-reads";

function inRouter(node: ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

describe("SectionCard", () => {
  it("names the section after its title and puts the title in a ruled bar heading", () => {
    render(
      <SectionCard testId="card" title="Standings">
        <p>Body</p>
      </SectionCard>,
    );

    const section = screen.getByRole("region", { name: "Standings" });
    expect(section).toHaveAttribute("data-testid", "card");
    expect(within(section).getByRole("heading", { level: 2, name: "Standings" })).toBeVisible();
    expect(within(section).getByText("Body")).toBeVisible();
  });

  it("draws one decorative icon before the title, and names the section by its words alone", () => {
    render(
      <SectionCard testId="card" icon={{ icon: Award, tone: "primary" }} title="Champions Cup">
        <p>Body</p>
      </SectionCard>,
    );

    expect(screen.getByRole("region", { name: "Champions Cup" })).toHaveAttribute("data-testid", "card");
    expect(screen.getByRole("heading", { name: "Champions Cup" }).innerHTML).toMatch(/^<svg [^>]*aria-hidden="true"/);
  });

  it("draws a box with 8px corners, and no box when bare while keeping the title and rule", () => {
    const { rerender } = render(<SectionCard testId="card" title="Rows"><p>Body</p></SectionCard>);
    expect(screen.getByTestId("card")).toHaveClass("rounded-lg", "border", "bg-card");

    rerender(<SectionCard bare testId="card" title="Owners"><p>Body</p></SectionCard>);
    expect(screen.getByTestId("card")).not.toHaveClass("border", "bg-card");
    expect(screen.getByRole("heading", { name: "Owners" })).toBeVisible();
  });

  it("marks a danger zone with a red border and a red title that defaults to Danger zone", () => {
    render(<SectionCard testId="card" tone="danger"><p>Body</p></SectionCard>);

    expect(screen.getByTestId("card")).toHaveClass("border-destructive/40");
    expect(screen.getByRole("heading", { name: "Danger zone" })).toHaveClass("text-destructive");
  });

  it("tells a danger zone's reader that its actions confirm first, unless the zone says otherwise", () => {
    const { rerender } = render(<SectionCard testId="card" tone="danger"><p>Body</p></SectionCard>);
    fireEvent.click(screen.getByTestId("card-help"));
    expect(screen.getByTestId("card-help-callout")).toHaveTextContent("Each of these asks you to confirm.");

    rerender(<SectionCard help="Leaving asks you to confirm." testId="card" title="Leave" tone="danger"><p>Body</p></SectionCard>);
    expect(screen.getByRole("heading", { name: "Leave" })).toBeVisible();
    expect(screen.getByTestId("card-help-callout")).toHaveTextContent("Leaving asks you to confirm.");
  });

  it("renders an h3 heading with its test id when asked for heading level 3", () => {
    render(
      <SectionCard headingLevel={3} title="Contests" titleTestId="card-title">
        <p>Body</p>
      </SectionCard>,
    );

    expect(screen.getByRole("heading", { level: 3, name: "Contests" })).toHaveAttribute("data-testid", "card-title");
  });

  it("titles a section nested inside another section with an h4", () => {
    render(<SectionCard headingLevel={4} title="Over 20 entries">{null}</SectionCard>);

    expect(screen.getByRole("heading", { level: 4, name: "Over 20 entries" })).toBeInTheDocument();
  });

  it("wraps the body in the card's padding only when padded is set", () => {
    const { rerender } = render(<SectionCard testId="card" title="Rows"><p>Body</p></SectionCard>);
    expect(screen.queryByTestId("card-body")).not.toBeInTheDocument();

    rerender(<SectionCard padded testId="card" title="Rows"><p>Body</p></SectionCard>);
    expect(screen.getByTestId("card-body")).toHaveClass("p-4");
  });

  it("ends with the footer link when it has one", () => {
    inRouter(
      <SectionCard footer={{ label: "All contests", testId: "card-footer", to: "/contests" }} title="Contests">
        <p>Body</p>
      </SectionCard>,
    );

    expect(screen.getByTestId("card-footer")).toHaveAttribute("href", "/contests");
  });
});

describe("SectionCard help", () => {
  it("names the (?) after the section's test id, so two sections on a page keep apart", () => {
    render(
      <>
        <SectionCard help="What members see." testId="general" title="General"><p>a</p></SectionCard>
        <SectionCard help="What each place earns." testId="cups" title="Championships"><p>b</p></SectionCard>
      </>,
    );

    fireEvent.click(screen.getByTestId("cups-help"));
    expect(screen.getByTestId("cups-help-callout")).toHaveTextContent("What each place earns.");
    expect(screen.queryByTestId("general-help-callout")).not.toBeInTheDocument();
  });

  it("ends the (?)'s sentences with its one link on, such as How to Play", () => {
    inRouter(
      <SectionCard help="Tap a team to pick it." helpLink={{ label: "How to play", to: "/how-to-play/pick-em" }} testId="picks" title="Pick each game"><p>a</p></SectionCard>,
    );

    fireEvent.click(screen.getByTestId("picks-help"));
    expect(screen.getByTestId("picks-help-callout")).toHaveTextContent("Tap a team to pick it.");
    expect(screen.getByTestId("picks-help-link")).toHaveAttribute("href", "/how-to-play/pick-em");
  });
});

describe("SectionTitle", () => {
  it("shows how the section works behind a (?) help tip, not on the page", () => {
    render(<SectionTitle help="Finished ones are under Past." testId="title" title="Current contests" />);

    expect(screen.queryByText("Finished ones are under Past.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "How this section works" }));
    expect(screen.getByTestId("title-help-callout")).toHaveTextContent("Finished ones are under Past.");
  });

  it("shows no (?) without help text", () => {
    render(<SectionTitle title="Yours" />);

    expect(screen.queryByRole("button", { name: "How this section works" })).not.toBeInTheDocument();
  });

  it("puts the trailing badge or count in the title bar beside the title", () => {
    render(<SectionTitle title="Finishes" trailing={<span data-testid="count">3 contests final</span>} />);

    expect(screen.getByTestId("count")).toHaveTextContent("3 contests final");
    expect(screen.getByRole("heading", { name: "Finishes" })).not.toHaveTextContent("3 contests final");
  });
});

describe("SectionRow", () => {
  it("shows the name, its fact lines and its figure in the shared row type", () => {
    render(
      <SectionRows testId="rows">
        <SectionRow aside={<span>Live</span>} facts="Live · 14 entries" name="NFL Week 12" note="You're 3rd" value="3rd" valueTestId="value" />
      </SectionRows>,
    );

    expect(screen.getByText("NFL Week 12")).toHaveClass("font-semibold", "text-foreground");
    expect(screen.getByText("Live · 14 entries")).toHaveClass("text-sm", "text-muted-foreground");
    expect(screen.getByText("You're 3rd")).toHaveClass("text-sm", "text-muted-foreground");
    expect(screen.getByTestId("value")).toHaveClass("font-semibold", "tabular-nums");
    expect(within(screen.getByTestId("rows")).getByText("Live")).toBeInTheDocument();
  });

  it("shades every other row", () => {
    render(
      <SectionRows testId="rows">
        <SectionRow name="One" testId="one" />
        <SectionRow name="Two" testId="two" />
      </SectionRows>,
    );

    const items = within(screen.getByTestId("rows")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    items.forEach((item) => expect(item).toHaveClass("even:bg-row-alt"));
  });

  it("opens its destination from anywhere on the row when it has one", () => {
    inRouter(
      <SectionRows>
        <SectionRow name="Masters" testId="row" to="/contests/1" />
      </SectionRows>,
    );

    expect(screen.getByTestId("row")).toHaveAttribute("href", "/contests/1");
  });

  it("keeps its buttons outside its link, so a button is its own target while the rest of the row still opens the destination", () => {
    const onClick = vi.fn();
    inRouter(
      <SectionRows>
        <SectionRow actions={<button onClick={onClick} type="button">Edit picks</button>} name="Masters" testId="row" to="/contests/1" />
      </SectionRows>,
    );

    const link = screen.getByTestId("row-link");
    expect(link).toHaveAttribute("href", "/contests/1");
    expect(link).toHaveAccessibleName("Masters");
    const button = screen.getByRole("button", { name: "Edit picks" });
    expect(link).not.toContainElement(button);
    expect(screen.getByTestId("row-actions")).toContainElement(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("tints the row the viewer came from and scrolls it into view", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    render(
      <SectionRows>
        <SectionRow isHighlighted name="Masters" testId="row" />
      </SectionRows>,
    );

    expect(screen.getByTestId("row")).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("row")).toHaveClass("bg-primary/10");
    expect(scroll).toHaveBeenCalledTimes(1);
    scroll.mockRestore();
  });

  it("marks the chosen row current and tinted without scrolling to it", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    inRouter(
      <SectionRows>
        <SectionRow isSelected name="2025" testId="row" to="/team?year=2025" />
      </SectionRows>,
    );

    expect(screen.getByTestId("row")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("row")).toHaveClass("bg-primary/10");
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it("leads with its checkbox and makes the whole row the checkbox's label, so a tap on the name toggles it", () => {
    const onChange = vi.fn();
    render(
      <SectionRows>
        <SectionRow control={<input onChange={onChange} type="checkbox" />} facts="Weekly" name="League digest" testId="row" />
      </SectionRows>,
    );

    const row = screen.getByTestId("row");
    expect(row.tagName).toBe("LABEL");
    expect(row).toContainElement(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("League digest"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("checkbox", { name: /League digest/ })).toBeChecked();
  });

  it("leads with its picture before the name when given one, and draws no picture frame without one", () => {
    const { rerender } = render(
      <SectionRows>
        <SectionRow name="Masters Pool" picture={<svg data-testid="picture" />} testId="row" />
      </SectionRows>,
    );

    const frame = screen.getByTestId("row-picture");
    expect(frame).toContainElement(screen.getByTestId("picture"));
    expect(frame).toHaveClass("aspect-[16/10]");
    expect(frame.compareDocumentPosition(screen.getByText("Masters Pool")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    rerender(
      <SectionRows>
        <SectionRow name="Masters Pool" testId="row" />
      </SectionRows>,
    );
    expect(screen.queryByTestId("row-picture")).not.toBeInTheDocument();
  });

  it.each(["row", "setting", "action"] as const)("puts one (?) after the name of a %s row and one icon before it, leaving the name as its words", async (layout) => {
    render(
      <SectionRows>
        <SectionRow help={{ label: "About deleting your account", testId: "row-help", text: "You can delete it once you run no league." }} icon={{ icon: Award, tone: "muted" }} layout={layout} name="Delete account" testId="row" />
      </SectionRows>,
    );

    expect(screen.getByTestId("row").innerHTML).toMatch(/<svg [^>]*aria-hidden="true".*<\/svg>Delete account/);
    fireEvent.click(screen.getByRole("button", { name: "About deleting your account" }));
    expect(await screen.findByText("You can delete it once you run no league.")).toBeInTheDocument();
  });

  it("ends a row that goes somewhere in one arrow after its figure, hidden from a screen reader, and shows it can be pressed", () => {
    render(<SectionRows><SectionRow name="Masters Pool" testId="row" to="/c/1" value="3rd" valueTestId="value" /></SectionRows>, { wrapper: MemoryRouter });

    const arrow = screen.getByTestId("section-row-opens");
    expect(arrow).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("value").compareDocumentPosition(arrow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Masters Pool/ })).toHaveAttribute("data-pressable", "true");
  });

  it("gives a row that opens nothing no arrow, no pressable look and no tab stop, so it never looks pressable", async () => {
    render(<SectionRows><SectionRow name="Deleted contest" testId="row" value="$49" /></SectionRows>);

    expect(screen.queryByTestId("section-row-opens")).not.toBeInTheDocument();
    expect(screen.getByTestId("row")).not.toHaveAttribute("data-pressable");
    await userEvent.tab();
    expect(document.body).toHaveFocus();
  });

  it("shows that a row that is its checkbox's label can be pressed but gives it no arrow, since pressing it goes nowhere", () => {
    render(<SectionRows><SectionRow control={<input type="checkbox" />} name="Weekly email" testId="row" /></SectionRows>);

    expect(screen.getByTestId("row")).toHaveAttribute("data-pressable", "true");
    expect(screen.queryByTestId("section-row-opens")).not.toBeInTheDocument();
  });

  it("puts the arrow after the row's buttons when it has both, and outside every button, so pressing it is not pressing one", () => {
    render(<SectionRows><SectionRow actions={<button type="button">Edit picks</button>} name="Rose Bowl" testId="row" to="/c/2" /></SectionRows>, { wrapper: MemoryRouter });

    const arrow = screen.getByTestId("section-row-opens");
    expect(screen.getByRole("button", { name: "Edit picks" }).compareDocumentPosition(arrow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit picks" })).not.toContainElement(arrow);
    expect(screen.getByTestId("row")).toHaveAttribute("data-pressable", "true");
  });

  it("draws no arrow and no pressable look on a row that only holds buttons", () => {
    render(<SectionRows><SectionRow actions={<button type="button">Remove</button>} name="Sam" testId="row" /></SectionRows>);

    expect(screen.queryByTestId("section-row-opens")).not.toBeInTheDocument();
    expect(screen.getByTestId("row")).not.toHaveAttribute("data-pressable");
  });

  it("draws a long name whole, and says that it wraps only while it does", () => {
    let height = 48;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ lineHeight: "24px" } as CSSStyleDeclaration);
    render(<SectionRows><SectionRow name="A free grant with a long reason" testId="row" to="/c/1" value="$0" /></SectionRows>, { wrapper: MemoryRouter });

    expect(screen.getByText("A free grant with a long reason")).toBeInTheDocument();
    expect(screen.getByTestId("row")).toHaveAttribute("data-name-wraps", "true");

    height = 24;
    act(() => resizeAll());
    expect(screen.getByTestId("row")).not.toHaveAttribute("data-name-wraps");
    vi.restoreAllMocks();
  });

  it("does not compile a (?) on a row that is itself a link, whose button would sit inside the link", () => {
    const help = { label: "About the cup", testId: "cup-help", text: "How it works." };
    // @ts-expect-error -- a row with `to` takes no `help`
    const row = <SectionRow help={help} name="Champions Cup" to="/cup" />;

    expect(row.props).toHaveProperty("to", "/cup");
  });

  it("leaves an ordinary row untinted, unmarked and without a figure", () => {
    render(
      <SectionRows>
        <SectionRow name="Masters" testId="row" valueTestId="value" />
      </SectionRows>,
    );

    expect(screen.getByTestId("row")).not.toHaveAttribute("data-highlighted");
    expect(screen.getByTestId("row")).not.toHaveAttribute("aria-current");
    expect(screen.queryByTestId("value")).not.toBeInTheDocument();
  });
});

describe("SectionBody", () => {
  it("pads a grid or chart that sits beside rows in the same card", () => {
    render(<SectionBody testId="body"><p>Grid</p></SectionBody>);

    expect(screen.getByTestId("body")).toHaveClass("p-4");
    expect(screen.getByText("Grid")).toBeVisible();
  });
});

describe("SectionNote", () => {
  it("draws a line about the data muted, and in the body colour when it leads the section", () => {
    const { rerender } = render(<SectionNote testId="note">If the live contests ended now…</SectionNote>);
    expect(screen.getByTestId("note")).toHaveClass("text-sm", "text-muted-foreground");

    rerender(<SectionNote testId="note" tone="default">Birdie Bandits leads by 15 points.</SectionNote>);
    expect(screen.getByTestId("note")).toHaveClass("text-sm", "text-foreground");
    expect(screen.getByTestId("note")).not.toHaveClass("text-muted-foreground");
  });
});

describe("SectionEmpty", () => {
  it("says there is nothing in one italic muted line", () => {
    render(<SectionEmpty testId="empty">No open or live contests.</SectionEmpty>);

    expect(screen.getByTestId("empty")).toHaveTextContent("No open or live contests.");
    expect(screen.getByTestId("empty")).toHaveClass("italic", "text-muted-foreground");
  });
});

describe("SectionFooterLink", () => {
  it("links on in blue small caps with an arrow, never as a button", () => {
    inRouter(<SectionFooterLink label="All contests" testId="footer" to="/contests" />);

    const link = screen.getByTestId("footer");
    expect(link).toHaveAttribute("href", "/contests");
    expect(link).toHaveTextContent("All contests→");
    expect(link).toHaveClass("uppercase", "text-label", "font-display");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is at least 44px tall on a phone, so it is easy to tap", () => {
    inRouter(<SectionFooterLink label="All contests" testId="footer" to="/contests" />);

    expect(screen.getByTestId("footer")).toHaveClass("max-sm:min-h-11");
  });
});

describe("SectionCard edit", () => {
  it("puts one Edit button in the title, named for the section, that asks to open its dialog", () => {
    const onEdit = vi.fn();
    render(
      <SectionCard edit={{ onClick: onEdit, testId: "profile-edit" }} title="Profile">
        <SectionRows><SectionRow layout="setting" name="Name" value="Sam Lee" /></SectionRows>
      </SectionCard>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit Profile" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("profile-edit")).toHaveTextContent("Edit");
  });

  it("shows no Edit button for a section without edit", () => {
    render(
      <SectionCard title="Profile">
        <SectionRows><SectionRow layout="setting" name="Name" value="Sam Lee" /></SectionRows>
      </SectionCard>,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("SectionRow setting layout", () => {
  it("shows the setting's name at the left and its current value at the right, as a list item", () => {
    render(
      <SectionRows>
        <SectionRow layout="setting" name="Username" testId="profile-username" value="samlee" valueTestId="profile-username-value" />
      </SectionRows>,
    );

    const row = screen.getByTestId("profile-username");
    expect(row).toHaveClass("justify-between");
    expect(row).toHaveTextContent("Usernamesamlee");
    expect(screen.getByTestId("profile-username-value")).toHaveClass("font-semibold", "text-sm");
    expect(screen.getByRole("listitem")).toContainElement(row);
  });

  it("keeps a row's own control, such as a switch, at the row's end in place of a value", () => {
    render(
      <SectionRows>
        <SectionRow aside={<button type="button">Turn off</button>} layout="setting" name="Results" testId="results" />
      </SectionRows>,
    );

    expect(within(screen.getByTestId("results")).getByRole("button", { name: "Turn off" })).toBeInTheDocument();
  });
});

describe("SectionRow stacked layout", () => {
  it("puts a long figure on its own wrapping line under the whole name, so neither squeezes the other on a phone", () => {
    const holders = "6 entries · Avery Adams, Sony Open picks (2026), Blake Brooks, Grand Prix of St. Petersburg picks (2026) and Devon Diaz, Daytona 500 picks (2026)";
    render(
      <SectionRows>
        <SectionRow facts="Next best: 5 entries" layout="stacked" name="Most entries in a contest won" testId="record" value={holders} valueTestId="record-value" />
      </SectionRows>,
    );

    const row = screen.getByTestId("record");
    expect(row).toHaveTextContent(`Most entries in a contest won${holders}Next best: 5 entries`);
    expect(screen.getByText("Most entries in a contest won")).not.toHaveClass("truncate");
    const value = screen.getByTestId("record-value");
    expect(value).toHaveClass("block", "break-words", "font-semibold");
    expect(screen.getByRole("listitem")).toContainElement(row);
  });
});

describe("SectionRow action layout", () => {
  it("shows a danger action's whole name and what it does in its own block, with its button under them on a phone and beside them from sm", () => {
    render(
      <SectionRows>
        <SectionRow
          aside={<button type="button">Inactivate league</button>}
          facts={<><span>Stops new entries.</span><span>Could not do it.</span></>}
          layout="action"
          name="Inactivate a league with a long name"
          testId="inactivate"
        />
      </SectionRows>,
    );

    const row = screen.getByTestId("inactivate");
    expect(row).toHaveClass("flex-col", "sm:flex-row");
    expect(screen.getByText("Inactivate a league with a long name")).not.toHaveClass("truncate");
    expect(row).toHaveTextContent("Inactivate a league with a long nameStops new entries.Could not do it.");
    expect(within(row).getByRole("button", { name: "Inactivate league" })).toBeInTheDocument();
  });

  it("does not tint on hover, since the row itself does nothing when clicked", () => {
    render(
      <SectionRows>
        <SectionRow aside={<button type="button">Delete</button>} layout="action" name="Delete contest" testId="delete" />
      </SectionRows>,
    );

    expect(screen.getByTestId("delete").className).not.toMatch(/hover:/);
    expect(screen.getByRole("listitem").className).not.toMatch(/hover:/);
  });
});

describe("SectionCard with views", () => {
  const PERIODS = [{ label: "This year", value: "year" }, { label: "All time", value: "all" }] as const;
  const Address = () => <p data-testid="address">{useLocation().search}</p>;

  it("draws the switch in the title bar beside the section's name, not inside the heading, and keeps the choice in the address", () => {
    inRouter(<><SectionCard testId="card" title="Wins" views={{ choices: PERIODS, label: "Period to show", param: "period" }}>Body</SectionCard><Address /></>);

    expect(screen.getByRole("heading", { name: "Wins" })).toHaveTextContent(/^Wins$/);
    expect(screen.getByRole("radio", { name: "This year" })).toBeChecked();

    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Period to show" })).getByRole("radio", { name: "All time" }));

    expect(screen.getByRole("radio", { name: "All time" })).toBeChecked();
    expect(screen.getByTestId("address")).toHaveTextContent("?period=all");
  });

  it("shows the counts the page read from the API, and reads them out in words", () => {
    inRouter(
      <SectionCard title="Results" views={{ choices: [{ count: 7, label: "Teams", value: "teams" }, { count: 1, label: "Players", value: "players" }], countNoun: "page.shared.gridRowEntry", label: "Results to show", param: "show" }}>
        Body
      </SectionCard>,
    );

    expect(screen.getByRole("radio", { name: "Teams, 7 entries" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Players, 1 entry" })).not.toBeChecked();
  });

  it("draws views that are pages of their own as links, the open one marked current", () => {
    inRouter(
      <SectionCard title="Team history" views={{ label: "History to show", links: [{ isChosen: true, label: "One year", to: "/year" }, { isChosen: false, label: "All time", to: "/all" }] }}>
        Body
      </SectionCard>,
    );

    const nav = screen.getByRole("navigation", { name: "History to show" });
    expect(within(nav).getByRole("link", { current: "page" })).toHaveTextContent("One year");
    expect(within(nav).getByRole("link", { name: "All time" })).toHaveAttribute("href", "/all");
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });
});

describe("SectionStack", () => {
  it("divides a section's row list from a form or notice beside it, like rows", () => {
    render(
      <SectionStack testId="stack">
        <SectionRows><SectionRow layout="setting" name="Entries" value="12" /></SectionRows>
        <SectionBody testId="stack-body">A notice</SectionBody>
      </SectionStack>,
    );

    expect(screen.getByTestId("stack")).toHaveClass("divide-y", "divide-border");
    expect(screen.getByTestId("stack-body")).toHaveTextContent("A notice");
  });
});

describe("SectionRow value", () => {
  const LAYOUTS = ["row", "setting", "stacked"] as const;

  it.each(LAYOUTS)("draws a fact by its kind in a %s row", (layout) => {
    render(<SectionRows><SectionRow layout={layout} name="Status" value={{ kind: "status", enumName: "UserStatus", value: UserStatus.INACTIVE }} valueTestId="value" /></SectionRows>);

    expect(screen.getByTestId("value")).toHaveTextContent(enumLabel("UserStatus", UserStatus.INACTIVE));
  });

  it.each(LAYOUTS)("says in the row's own words that a %s row has nothing, apart from a value", (layout) => {
    render(<SectionRows><SectionRow layout={layout} name="Description" valueNone="Not set" valueTestId="value" /></SectionRows>);

    expect(screen.getByTestId("value")).toHaveTextContent(/^Not set$/);
    expect(screen.getByText("Not set")).toHaveAttribute("data-value-state", "none");
  });

  const read = (over: Partial<QueryLike<string[]>>): QueryLike<string[]> => ({ data: undefined, isError: false, error: null, refetch: vi.fn(), ...over });
  const members = (names: string[]) => (names.length ? { value: names.join(", ") } : { valueNone: "None" });
  const drawRead = (query: QueryLike<string[]>) => render(<SectionRows><SectionRow layout="setting" name="Commissioners" testId="row" {...rowValueOf(query, members)} /></SectionRows>);

  it("holds a loading value's place with a bar that is not read out, row by row", () => {
    drawRead(read({}));

    expect(screen.getByTestId("section-row-value-loading")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("row")).toHaveTextContent(/^Commissioners$/);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says a value could not load, with no Try again in the row", () => {
    drawRead(read({ isError: true, error: new Error("down") }));

    expect(screen.getByText("Couldn't load")).toHaveAttribute("data-value-state", "failed");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the read's answer, or that it holds nothing", () => {
    const { unmount } = drawRead(read({ data: ["Sam", "Casey"] }));
    expect(screen.getByTestId("row")).toHaveTextContent(/^CommissionersSam, Casey$/);
    unmount();

    drawRead(read({ data: [] }));
    expect(screen.getByTestId("row")).toHaveTextContent(/^CommissionersNone$/);
  });

  it("takes one of a value, words for none and a state, never two", () => {
    const refused = [
      // @ts-expect-error -- a value and words for having none
      <SectionRow key="none" name="Clock" value="24 hour" valueNone="Not set" />,
      // @ts-expect-error -- a value and a state
      <SectionRow key="state" name="Clock" value="24 hour" valueState="loading" />,
      // @ts-expect-error -- a second line takes words, not a drawing
      <SectionRow key="note" name="Clock" note={<span>24 hour</span>} />,
    ];
    expect(refused).toHaveLength(3);
  });

  it("gives its second line the row's test id with -note", () => {
    render(<SectionRows><SectionRow name="Masters" note="You're 3rd" testId="row" /></SectionRows>);

    expect(screen.getByTestId("row-note")).toHaveTextContent(/^You're 3rd$/);
  });
});
