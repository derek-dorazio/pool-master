import type { StoryObj } from "@storybook/react-vite";
import { ChoiceCards } from "./choice-cards";
import { ChoiceList } from "./choice-list";
import { FilterPicker } from "./filter-picker";
import { PageTabs } from "./page-tabs";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Navigation/ChoiceList",
  component: ChoiceList,
  decorators: [(Story) => <div className="w-52"><Story /></div>],
  args: {
    "aria-label": "Sports and leagues",
    items: [
      { isChosen: false, label: "All sports", to: "?", tone: "heading" },
      { count: 6, isChosen: false, label: "Football", to: "?sport=football", tone: "heading" },
      { count: 8, isChosen: false, label: "Hockey", to: "?sport=hockey", tone: "heading" },
      { depth: 1, isChosen: false, label: "NHL", to: "?sport=hockey&league=nhl" },
      { depth: 2, isChosen: false, label: "Regular season", to: "?sport=hockey&league=nhl&part=nhl" },
      { depth: 2, isChosen: true, label: "Stanley Cup Final", to: "?sport=hockey&league=nhl&part=stanley-cup-final" },
      { depth: 1, isChosen: false, label: "PWHL", to: "?sport=hockey&league=pwhl" },
      { depth: 1, isChosen: false, label: "+ 3 more", to: "?sport=hockey", tone: "muted" },
      { count: 14, isChosen: false, label: "Soccer", to: "?sport=soccer", tone: "heading" },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { ChoiceList },
        kind: "primitive",
        job: "A column of indented links in a card that filters one page by a long nested list, such as every sport and league.",
        useWhen: "One page is filtered by a nested list too long to show at once.",
        notWhen: [
          { when: "it moves between the pages of an area", use: { PageTabs } },
          { when: "each option needs a line to choose by, and the choice decides what the page below is", use: { ChoiceCards } },
          { when: "the screen is a phone, or the choices are flat", use: { FilterPicker } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ChoiceList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Sports as headings with their counts, a sport's leagues under it and a league's rounds under that. */
export const Default: Story = {};

/** A league chosen, with the tick a choice can carry, such as Create contest's "used this year". */
export const LeagueChosen: Story = {
  args: {
    items: [
      { count: 6, isChosen: false, label: "Football", to: "?sport=football", tone: "heading" },
      { count: 8, isChosen: false, label: "Hockey", to: "?sport=hockey", tone: "heading" },
      { depth: 1, isChosen: true, label: "NHL", mark: "Used this year", to: "?sport=hockey&league=nhl" },
      { depth: 1, isChosen: false, label: "PWHL", to: "?sport=hockey&league=pwhl" },
      { count: 14, isChosen: false, label: "Soccer", to: "?sport=soccer", tone: "heading" },
    ],
  },
};

/** A sport chosen: the heading line carries the same tint and gold edge as a league. */
export const SportChosen: Story = {
  args: {
    items: [
      { count: 6, isChosen: false, label: "Football", to: "?sport=football", tone: "heading" },
      { count: 8, isChosen: true, label: "Hockey", to: "?sport=hockey", tone: "heading" },
      { depth: 1, isChosen: false, label: "NHL", to: "?sport=hockey&league=nhl" },
      { depth: 1, isChosen: false, label: "PWHL", to: "?sport=hockey&league=pwhl" },
    ],
  },
};
