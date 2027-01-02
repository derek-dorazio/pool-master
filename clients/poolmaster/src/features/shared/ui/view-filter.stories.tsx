import type { StoryObj } from "@storybook/react-vite";
import { useListView, type ListViews } from "./list-views";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { ViewFilter } from "./view-filter";
import { FilterPicker } from "./filter-picker";
import { PartPicker } from "./part-picker";
import { PageTabs } from "./page-tabs";
import { SegmentedControl } from "./tabs";
import { Switch } from "./switch";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const PERIODS = {
  label: "Period to show",
  param: "period",
  choices: [
    { label: "This year", value: "year" },
    { label: "All time", value: "all" },
  ],
} as const satisfies ListViews;

const ROWS = {
  all: [{ facts: "9 seasons", name: "Bogey Nights", value: "14 wins" }, { facts: "6 seasons", name: "Sofa Kings", value: "11 wins" }],
  year: [{ facts: "4 contests", name: "Sofa Kings", value: "2 wins" }, { facts: "4 contests", name: "Bogey Nights", value: "1 win" }],
};

/** A section's switch: the card draws it from `views`, and the page reads the chosen view with `useListView`. */
function StandingsCard() {
  const period = useListView(PERIODS);
  return (
    <SectionCard title="Wins" views={PERIODS}>
      <SectionRows>
        {ROWS[period].map((row) => <SectionRow key={row.name} {...row} />)}
      </SectionRows>
    </SectionCard>
  );
}

const meta = {
  title: "Navigation/ViewFilter",
  component: ViewFilter,
  args: {
    "aria-label": "Invites to show",
    onChange: () => undefined,
    options: [{ label: "Pending", value: "pending" }, { label: "Expired", value: "expired" }],
    value: "pending",
  },
  parameters: {
    inventory: [
      {
        piece: { ViewFilter },
        kind: "primitive",
        job: "The list switch: two to four fixed views of one list or one card's subject (Active or History, Pending or Expired), as one small control in that card's own title bar, with each view's count.",
        useWhen: "One card shows a short, fixed set of views of the one thing it is about. A page never places it: give `views` to a DataGrid or a SectionCard, which draws it and keeps the choice in the page's address. Declare the views once, outside the component; a page whose read depends on the choice gives the same object to `useListView`.",
        notWhen: [
          { when: "the choices come from data, which may be more than four", use: { PartPicker } },
          { when: "there are more than four choices", use: { FilterPicker } },
          { when: "it opens another page or another part of the page's area", use: { PageTabs } },
          { when: "it chooses a value in a form", use: { SegmentedControl } },
          { when: "it is one setting, on or off", use: { Switch } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ViewFilter>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The control alone. Pages never place it: a `DataGrid` or a `SectionCard` draws it from `views`. */
export const InvitesToShow: Story = {};

/** With the count of each view's rows, which a grid that holds them all adds by itself. */
export const Counted: Story = {
  args: {
    options: [
      { count: { noun: "page.shared.gridRowInvite", total: 12 }, label: "Pending", value: "pending" },
      { count: { noun: "page.shared.gridRowInvite", total: 3 }, label: "Expired", value: "expired" },
    ],
  },
};

/** In a section's title bar, beside the section's name. */
export const InASection: Story = { render: () => <StandingsCard /> };

/** In a section whose views are pages of their own: the same look, drawn as links. */
export const InASectionAsLinks: Story = {
  render: () => (
    <SectionCard
      title="Team history"
      views={{ label: "History to show", links: [{ isChosen: true, label: "One year", to: "/2026" }, { isChosen: false, label: "All time", to: "/all" }] }}
    >
      <SectionRows>
        <SectionRow facts="Golf" name="Masters Tournament" value="3rd" />
      </SectionRows>
    </SectionCard>
  ),
};
