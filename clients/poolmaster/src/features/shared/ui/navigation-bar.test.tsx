import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { installScrollRowLayout } from "@/test/scroll-row-layout";
import { NavigationBar, type NavigationBarProps, type NavigationItem } from "./navigation-bar";

const item = (id: string, label: string, extra: Partial<NavigationItem> = {}): NavigationItem => ({ id, label, testId: `nav-${id}`, to: `/${id}`, ...extra });

const leagueItems = [item("home", "Home"), item("championships", "Championships"), item("team", "My team"), item("members", "Members")];
const championshipViews = [item("championship", "Championship"), item("trophies", "Trophy case"), item("race", "Points race")];
const manageItems = [item("findings", "Findings", { count: { value: 3, hint: "Findings that need an action" } }), item("sports", "Sports"), item("customers", "Customers")];
const eventViews = [item("field", "Field"), item("rounds", "Rounds")];
const roundParts = [item("round-1", "Round 1"), item("round-2", "Round 2")];

function showBar(props: NavigationBarProps) {
  render(
    <MemoryRouter>
      <NavigationBar {...props} />
    </MemoryRouter>,
  );
  return screen.getByRole("navigation", { name: props.label });
}

describe("NavigationBar", () => {
  it("draws every level 1 item as a link to its page inside the named navigation landmark", () => {
    const nav = showBar({ mode: "league", label: "League", items: leagueItems, current: "home" });

    expect(nav).toHaveAttribute("data-mode", "league");
    expect(within(nav).getByRole("link", { name: "Home" })).toHaveAttribute("href", "/home");
    expect(within(nav).getByRole("link", { name: "Championships" })).toHaveAttribute("href", "/championships");
    expect(within(nav).getAllByRole("link")).toHaveLength(4);
  });

  it("marks the chosen level 1 item as the current page when no second row is shown", () => {
    const nav = showBar({ mode: "league", label: "League", items: leagueItems, current: "team" });

    expect(within(nav).getByRole("link", { name: "My team" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current");
    expect(screen.queryByTestId("navigation-bar-second")).not.toBeInTheDocument();
  });

  it("marks no item as current when the page sits under none of them", () => {
    const nav = showBar({ mode: "league", label: "League", items: leagueItems, current: null });

    expect(within(nav).getAllByRole("link").filter((link) => link.hasAttribute("aria-current"))).toHaveLength(0);
  });

  it("marks the chosen second row item as the page and the bar item over it as its part", () => {
    const nav = showBar({
      mode: "league",
      label: "League",
      items: leagueItems,
      current: "championships",
      second: { label: "Championships", items: championshipViews, current: "trophies" },
    });

    expect(within(nav).getByRole("link", { name: "Championships" })).toHaveAttribute("aria-current", "true");
    expect(within(nav).getByRole("link", { name: "Trophy case" })).toHaveAttribute("aria-current", "page");
    expect(within(screen.getByTestId("navigation-bar-second")).getAllByRole("link")).toHaveLength(3);
  });

  it("marks only the chosen third row item as the page when all three levels are shown", () => {
    const nav = showBar({
      mode: "manage",
      label: "Manage",
      modeName: "Manage",
      items: manageItems,
      current: "sports",
      second: { label: "Event", items: eventViews, current: "rounds" },
      third: { label: "Rounds", items: roundParts, current: "round-2" },
    });

    expect(within(nav).getByRole("link", { name: "Sports" })).toHaveAttribute("aria-current", "true");
    expect(within(nav).getByRole("link", { name: "Rounds" })).toHaveAttribute("aria-current", "true");
    expect(within(nav).getByRole("link", { name: "Round 2" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Round 1" })).not.toHaveAttribute("aria-current");
  });

  it("draws no third row without a second row to attach it to", () => {
    showBar({
      mode: "manage",
      label: "Manage",
      modeName: "Manage",
      items: manageItems,
      current: "sports",
      third: { label: "Rounds", items: roundParts, current: "round-1" },
    });

    expect(screen.queryByTestId("navigation-bar-third")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Round 1" })).not.toBeInTheDocument();
  });

  it("puts a record page's way back first in the second row, as a link to its list", () => {
    showBar({
      mode: "manage",
      label: "Manage",
      modeName: "Manage",
      items: manageItems,
      current: "sports",
      second: { label: "Event", items: eventViews, current: "field", wayBack: { label: "NFL events", testId: "nav-way-back", to: "/leagues/nfl/events" } },
    });

    const links = within(screen.getByTestId("navigation-bar-second")).getAllByRole("link");
    expect(links[0]).toHaveAccessibleName("NFL events");
    expect(links[0]).toHaveAttribute("href", "/leagues/nfl/events");
    expect(links[0]).not.toHaveAttribute("aria-current");
    expect(links.map((link) => link.textContent)).toEqual(["NFL events", "Field", "Rounds"]);
  });

  it("keeps the second row's place while a record page's way back is still out, so the page under it does not move", () => {
    showBar({ mode: "league", label: "League", items: leagueItems, current: "home", second: { label: "Home", items: [], current: null } });

    const second = screen.getByTestId("navigation-bar-second");
    // The height sits inside the row's border, so the empty row and the filled one are the same size.
    expect(screen.getByTestId("navigation-bar-second-frame")).toHaveClass("min-h-11");
    expect(second).not.toHaveClass("min-h-11");
    expect(within(second).queryAllByRole("link")).toHaveLength(0);
  });

  it("cuts a long way back short instead of widening the page, and still gives the whole name", () => {
    const longName = "The Dorazio Family and Friends 2027 College Football Playoff Pick'em";
    showBar({
      mode: "league", label: "League", items: leagueItems, current: "home",
      second: { label: "Entry", items: [], current: null, wayBack: { label: longName, testId: "nav-way-back", to: "/contests/c1" } },
    });

    const wayBack = screen.getByTestId("nav-way-back");
    expect(wayBack).toHaveClass("min-w-0");
    expect(wayBack).toHaveAccessibleName(longName);
    expect(within(wayBack).getByTitle(longName)).toHaveClass("truncate");
    expect(screen.getByTestId("navigation-bar-way-back")).toHaveClass("min-w-0", "max-w-full");
    expect(screen.getByTestId("navigation-bar-way-back")).not.toHaveClass("flex-none");
  });

  it("holds a way back to half the row when the record has views, so the views stay in reach", () => {
    showBar({
      mode: "manage", label: "Manage", modeName: "Manage", items: leagueItems, current: "home",
      second: { label: "Event", items: [item("field", "Field")], current: "field", wayBack: { label: "NFL events", testId: "nav-way-back", to: "/events" } },
    });

    expect(screen.getByTestId("navigation-bar-way-back")).toHaveClass("max-w-[50%]");
  });

  it("gives the league's Commissioner tools link a full tap target on a phone, where it is the wrench alone", () => {
    showBar({ mode: "league", label: "League", items: leagueItems, current: "home", endLink: item("tools", "Commissioner tools") });

    expect(screen.getByTestId("nav-tools")).toHaveClass("min-h-11", "min-w-11");
  });

  it("opens Commissioner tools mode with the way back to the league, then the area's name, then its items", () => {
    const nav = showBar({
      mode: "tools",
      label: "Commissioner tools",
      modeName: "Commissioner tools",
      exit: { label: "League", testId: "nav-exit", to: "/league/abc" },
      items: [item("settings", "Settings"), item("members", "Members")],
      current: "settings",
    });

    expect(nav).toHaveAttribute("data-mode", "tools");
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["League", "Settings", "Members"]);
    expect(links[0]).toHaveAttribute("href", "/league/abc");
    expect(screen.getByTestId("navigation-bar-mode")).toHaveTextContent("Commissioner tools");
  });

  it("holds the way out and the mode's mark outside the scrolling items, and draws the mode's name from the sm width up while still reading it out", () => {
    showBar({
      mode: "tools",
      label: "Commissioner tools",
      modeName: "Commissioner tools",
      exit: { label: "League", testId: "nav-exit", to: "/league/abc" },
      items: [item("settings", "Settings"), item("members", "Members")],
      current: "settings",
    });

    const start = screen.getByTestId("navigation-bar-start");
    expect(start).toHaveClass("flex-none");
    expect(within(start).getByTestId("nav-exit")).toBeInTheDocument();
    expect(within(start).getByText("Commissioner tools")).toHaveClass("max-sm:sr-only");
    // The items scroll in their own row, which the start is not part of.
    expect(within(start).queryByRole("list")).not.toBeInTheDocument();
    expect(within(start).queryByTestId("nav-settings")).not.toBeInTheDocument();
    expect(screen.getByTestId("navigation-bar-mode")).toHaveClass("min-h-11");
  });

  it("marks the chosen item as the part the page sits in, not the page, when the page is beneath it", () => {
    showBar({ mode: "league", label: "League", items: leagueItems, current: "home", beneath: true });

    expect(screen.getByTestId("nav-home")).toHaveAttribute("aria-current", "true");
  });

  it("marks the chosen second row item as its part when the page is beneath that item", () => {
    showBar({
      mode: "league", label: "League", items: leagueItems, current: "home",
      second: { label: "Views", items: [item("teams", "Teams")], current: "teams", beneath: true },
    });

    expect(screen.getByTestId("nav-teams")).toHaveAttribute("aria-current", "true");
  });

  it("names Manage mode in its bar and gives it no way out", () => {
    const nav = showBar({ mode: "manage", label: "Manage", modeName: "Manage", items: manageItems, current: "findings" });

    expect(nav).toHaveAttribute("data-mode", "manage");
    expect(screen.getByTestId("navigation-bar-mode")).toHaveTextContent("Manage");
    expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/findings", "/sports", "/customers"]);
  });

  it("shows an item's count after its name and says what it counts in the link's name", () => {
    showBar({ mode: "manage", label: "Manage", modeName: "Manage", items: manageItems, current: "findings" });

    expect(screen.getByRole("link", { name: /^Findings\s*3\s*Findings that need an action$/ })).toBeInTheDocument();
    expect(screen.getByTestId("nav-sports")).toHaveTextContent(/^Sports$/);
  });

  it("holds the league's Commissioner tools link at the end of the bar, named for a screen reader", () => {
    const nav = showBar({
      mode: "league",
      label: "League",
      items: leagueItems,
      current: "home",
      endLink: item("tools", "Commissioner tools"),
    });

    const links = within(nav).getAllByRole("link");
    expect(links.at(-1)).toHaveAccessibleName("Commissioner tools");
    expect(links.at(-1)).toHaveAttribute("href", "/tools");
    expect(links.at(-1)).not.toHaveAttribute("aria-current");
  });

  it("moves through the keyboard in order: way out, bar, way back, second row, third row", async () => {
    const user = userEvent.setup();
    showBar({
      mode: "tools",
      label: "Commissioner tools",
      modeName: "Commissioner tools",
      exit: { label: "League", testId: "nav-exit", to: "/league/abc" },
      items: [item("settings", "Settings")],
      current: "settings",
      second: { label: "Settings", items: [item("general", "General")], current: "general", wayBack: { label: "Members", testId: "nav-way-back", to: "/members" } },
      third: { label: "General", items: [item("part", "Part")], current: "part" },
    });

    const order: string[] = [];
    for (let press = 0; press < 5; press += 1) {
      await user.tab();
      order.push(document.activeElement?.textContent ?? "");
    }
    expect(order).toEqual(["League", "Settings", "Members", "General", "Part"]);
  });

  it("scrolls a row on a phone so the chosen item of each level is in view", () => {
    const layout = installScrollRowLayout({ rowWidth: 200, tabWidth: 100 });
    try {
      showBar({
        mode: "league",
        label: "League",
        items: leagueItems,
        current: "members",
        second: { label: "Members", items: championshipViews, current: "race" },
      });

      const firstRow = within(screen.getByTestId("navigation-bar-first")).getByRole("list");
      const secondRow = within(screen.getByTestId("navigation-bar-second")).getByRole("list");
      expect(firstRow.scrollLeft).toBeGreaterThan(0);
      expect(secondRow.scrollLeft).toBeGreaterThan(0);
    } finally {
      layout.restore();
    }
  });

  it("shows the whole chosen item on a narrow phone when it fits the row, even where the faded edges would not leave it room", () => {
    // The row is barely wider than one item, as beside the held start of the tools bar at 320px.
    const layout = installScrollRowLayout({ rowWidth: 106, tabWidth: 91 });
    try {
      showBar({ mode: "league", label: "League", items: leagueItems, current: "team" });

      const row = within(screen.getByTestId("navigation-bar-first")).getByRole("list");
      const chosenLeft = 2 * 91;
      expect(row.scrollLeft).toBeLessThanOrEqual(chosenLeft);
      expect(row.scrollLeft + 106).toBeGreaterThanOrEqual(chosenLeft + 91);
    } finally {
      layout.restore();
    }
  });
});
