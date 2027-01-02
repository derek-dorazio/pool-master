import type { StoryObj } from "@storybook/react-vite";
import { actionOf } from "./action-of";
import { DropdownMenu } from "./dropdown-menu";
import { FilterPicker } from "./filter-picker";
import { LeagueChooser, type LeagueChooserRow } from "./league-chooser";
import { NavigationBar } from "./navigation-bar";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const ROWS: LeagueChooserRow[] = [
  { id: "WARRIORS", name: "Weekend Warriors", to: "/league/WARRIORS", isCurrent: true, isCommissioner: true, quietNote: null, iconKey: "GOLF_FLAG" },
  { id: "OFFICE", name: "Office Pool", to: "/league/OFFICE", isCurrent: false, isCommissioner: false, quietNote: null, iconKey: "FOOTBALL" },
  { id: "OLD", name: "The Old Guard", to: "/league/OLD", isCurrent: false, isCommissioner: true, quietNote: "Not currently active", iconKey: "TROPHY" },
];

const actions = {
  join: actionOf.goes({ label: "Join another league", to: "?joinLeague=1" }),
  create: actionOf.goes({ label: "Create league", to: "?createLeague=1" }),
};

const meta = {
  title: "Navigation/LeagueChooser",
  component: LeagueChooser,
  args: { ...actions, current: { name: "Weekend Warriors", iconKey: "GOLF_FLAG" }, rows: ROWS, testId: "gallery-league-chooser" },
  decorators: [(Story) => <div className="max-w-[34rem] bg-surface-inverse p-4" data-surface="inverse"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { LeagueChooser },
        kind: "composite",
        job: "The app bar's chooser of the league the whole screen is about: the viewer's leagues as links with the current one checked, then Join another league and Create league.",
        useWhen: "Once, in the app bar, drawn by the app frame from the shell's data.",
        notWhen: [
          { when: "it chooses which record a page or a list shows", use: { FilterPicker } },
          { when: "it is a short list of actions", use: { DropdownMenu } },
          { when: "it moves between the pages of a league", use: { NavigationBar } },
        ],
        builtFrom: [{ DropdownMenu }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeagueChooser>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The current league named on the control and checked in the list; one league is not active and still a choice. */
export const Default: Story = {};

/** A long name ends in an ellipsis on the control, and wraps whole in the list. */
export const LongName: Story = {
  args: {
    current: { name: "The Thursday Night Golf and Football Society of Greater Springfield", iconKey: "GOLF_FLAG" },
    rows: [{ ...ROWS[0], id: "LONG", name: "The Thursday Night Golf and Football Society of Greater Springfield" }, ...ROWS.slice(1)],
  },
};

/** Enough leagues to scroll: the list scrolls inside itself and the two actions stay in view. */
export const ManyLeagues: Story = {
  args: {
    current: { name: "League number 3" },
    rows: Array.from({ length: 24 }, (_, index): LeagueChooserRow => ({
      id: `LEAGUE${index + 1}`,
      name: `League number ${index + 1}`,
      to: `/league/LEAGUE${index + 1}`,
      isCurrent: index === 2,
      isCommissioner: index % 5 === 0,
      quietNote: null,
    })),
  },
};

/** No league yet: the control asks for one, and the list is the two actions. */
export const NoLeagues: Story = { args: { current: null, rows: [] } };
