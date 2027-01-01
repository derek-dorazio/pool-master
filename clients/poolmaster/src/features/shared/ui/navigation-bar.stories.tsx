import type { StoryObj } from "@storybook/react-vite";
import { ChoiceList } from "./choice-list";
import { FilterPicker } from "./filter-picker";
import { NavigationBar, type NavigationItem } from "./navigation-bar";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const item = (id: string, label: string, extra: Partial<NavigationItem> = {}): NavigationItem => ({ id, label, testId: `nav-${id}`, to: `/${id}`, ...extra });

const leagueItems = [item("home", "Home"), item("championships", "Championships"), item("team", "My team"), item("members", "Members")];
const championshipViews = [item("championship", "Championship"), item("trophies", "Trophy case"), item("race", "Points race"), item("teams", "Teams"), item("all-years", "All years")];
const toolsItems = [item("settings", "Settings"), item("members", "Members"), item("invites", "Invites"), item("contests", "Contests")];
const settingsViews = [item("general", "General"), item("championships", "Championships"), item("event-emails", "Event emails"), item("plan", "Plan")];
const manageItems = [item("findings", "Findings", { count: { value: 3, hint: "Findings that need an action" } }), item("sports", "Sports"), item("customers", "Customers"), item("settings", "Settings")];
const sportsViews = [item("leagues", "Sport leagues"), item("profiles", "Profiles"), item("years", "Championship years")];
const eventViews = [item("field", "Field"), item("slots", "Slots"), item("rounds", "Rounds"), item("contests", "Contests"), item("activity", "Activity")];
const roundParts = [item("round-1", "Round 1"), item("round-2", "Round 2"), item("round-3", "Round 3"), item("final", "Final")];
const exit = { label: "League", testId: "nav-exit", to: "/league" };
const phone = { viewport: { defaultViewport: "mobile1" } };

const meta = {
  title: "Navigation/NavigationBar",
  component: NavigationBar,
  parameters: {
    layout: "fullscreen",
    inventory: [
      {
        piece: { NavigationBar },
        kind: "composite",
        job: "The bar under the app bar and its attached rows: where you are and where you can go, in the league, Commissioner tools and Manage.",
        useWhen: "Never from a page. The app shell draws it from the mode's menu; a new page gets a row in the page registry, and its mode's menu names it by key.",
        notWhen: [
          { when: "choosing a record", use: { FilterPicker } },
          { when: "showing part of one list", use: { ViewFilter } },
          { when: "a choice inside a form", use: { ChoiceList } },
        ],
      },
    ],
  },
  args: { mode: "league", label: "League", items: leagueItems, current: "home", endLink: item("tools", "Commissioner tools") },
} satisfies GalleryMeta<typeof NavigationBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The league's bar on a page with no views of its own: the chosen item carries the gold underline. */
export const League: Story = {};

/** A second row attached under the bar, joined to its bar item by the pointer. */
export const LeagueWithSecondRow: Story = {
  args: { current: "championships", second: { label: "Championships", items: championshipViews, current: "trophies" } },
};

export const LeagueWithSecondRowOnAPhone: Story = { ...LeagueWithSecondRow, parameters: phone };

/** A record page: the way back to its list comes first in the second row. */
export const LeagueRecordPage: Story = {
  args: { current: "members", second: { label: "Team", items: [], current: null, wayBack: { label: "Members", testId: "nav-way-back", to: "/members" } } },
};

/** A record page whose way back is still being read: the row holds its place, so nothing moves when it arrives. */
export const LeagueRecordPageWaiting: Story = {
  args: { current: "home", second: { label: "Home", items: [], current: null } },
};

/** A way back that is a long record name, on a phone: the name is cut short and the page does not scroll sideways. */
export const LeagueRecordPageWithALongNameOnAPhone: Story = {
  args: {
    current: "home",
    second: {
      label: "Entry",
      items: [],
      current: null,
      wayBack: { label: "The Dorazio Family and Friends 2027 College Football Playoff Pick'em", testId: "nav-way-back", to: "/contests/c1" },
    },
  },
  parameters: phone,
};

export const CommissionerTools: Story = {
  args: { mode: "tools", label: "Commissioner tools", modeName: "Commissioner tools", exit, items: toolsItems, current: "invites" },
};

export const CommissionerToolsWithSecondRow: Story = {
  args: { ...CommissionerTools.args, current: "settings", second: { label: "Settings", items: settingsViews, current: "general" } },
};

export const CommissionerToolsWithSecondRowOnAPhone: Story = { ...CommissionerToolsWithSecondRow, parameters: phone };

export const Manage: Story = {
  args: { mode: "manage", label: "Manage", modeName: "Manage", items: manageItems, current: "sports", second: { label: "Sports", items: sportsViews, current: "leagues" } },
};

/** All three levels on a record page: the way back, the record's views, and the open view's parts. */
export const ManageWithThreeLevels: Story = {
  args: {
    ...Manage.args,
    second: { label: "Event", items: eventViews, current: "rounds", wayBack: { label: "NFL events", testId: "nav-way-back", to: "/events" } },
    third: { label: "Rounds", items: roundParts, current: "round-2" },
  },
};

export const ManageWithThreeLevelsOnAPhone: Story = { ...ManageWithThreeLevels, parameters: phone };
