import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { SegmentedControl, Tabs } from "./tabs";
import { ChoiceCard } from "./choice-card";
import { PageTabs } from "./page-tabs";
import { Switch } from "./switch";
import { TabbedCard } from "./tabbed-card";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { refusalOf } from "./refusal";

const meta = {
  title: "Navigation/Tabs",
  component: Tabs,
  parameters: {
    inventory: [
      {
        piece: { Tabs },
        kind: "primitive",
        job: "The tab root a page's own tabs sit in when the views are kept in the page's state.",
        useWhen: "A page switches views without changing its address; PageTabs with `variant=\"state\"` draws the tabs inside it.",
        notWhen: [
          { when: "the tabs themselves are needed", use: { PageTabs } },
          { when: "the views are of one card", use: { TabbedCard } },
        ],
      },
      {
        piece: { SegmentedControl },
        kind: "primitive",
        job: "A segmented choice of one value.",
        useWhen: "Choosing a value inside a form or panel.",
        notWhen: [
          { when: "it switches a page's views", use: { PageTabs } },
          { when: "it narrows one list", use: { ViewFilter } },
          { when: "it is one setting, on or off", use: { Switch } },
          { when: "the options need more than a label", use: { ChoiceCard } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Tabs>;

export default meta;

function SegmentedDemo() {
  const [value, setValue] = useState("week");
  return (
    <SegmentedControl
      aria-label="Range"
      onChange={setValue}
      options={[
        { label: "This week", value: "week" },
        { label: "Season", value: "season" },
        { disabled: true, label: "All time", value: "all" },
      ]}
      value={value}
    />
  );
}

/** The API rules one choice out now: its segment is held, with the reason under them. */
export const RuledOut: StoryObj = {
  render: () => (
    <SegmentedControl
      aria-label="Range"
      onChange={() => undefined}
      options={[
        { label: "This week", value: "week" },
        { label: "Season", refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED"), value: "season" },
      ]}
      value="week"
    />
  ),
};

export const Segmented: StoryObj = { render: () => <SegmentedDemo /> };
