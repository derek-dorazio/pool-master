import type { StoryObj } from "@storybook/react-vite";
import { PageTabs } from "./page-tabs";
import { Tabs, TabsContent, SegmentedControl } from "./tabs";
import { Text } from "./text";
import { TabbedCard } from "./tabbed-card";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Navigation/PageTabs",
  component: PageTabs,
  args: {
    "aria-label": "League views",
    variant: "link",
    items: [
      { isActive: true, label: "Home", to: "/" },
      { isActive: false, label: "Contests", to: "/contests", count: 4 },
      { isActive: false, label: "My team", to: "/team" },
      { isActive: false, label: "Championships", to: "/championships" },
      { isActive: false, label: "Members", to: "/members", count: 24 },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { PageTabs },
        kind: "primitive",
        job: "A page's views as underlined tabs on the header's bottom line. On a phone they scroll sideways and keep the chosen one in view.",
        useWhen: "Moving between the views of a page or the pages of an area.",
        notWhen: [
          { when: "the views are of one card", use: { TabbedCard } },
          { when: "it narrows one list", use: { ViewFilter } },
          { when: "it chooses a value inside a form or panel", use: { SegmentedControl } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof PageTabs>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Views with their own address. On a phone the row scrolls and keeps the open tab in view. */
export const Links: Story = {};

/** Views held in the page's state, inside the page's own `Tabs` root. */
export const State: StoryObj = {
  render: () => (
    <Tabs defaultValue="current">
      <PageTabs
        aria-label="Contest views"
        items={[
          { label: "Current", value: "current", count: 2 },
          { label: "Past", value: "past" },
        ]}
        variant="state"
      />
      <TabsContent value="current"><Text>Current contests go here.</Text></TabsContent>
      <TabsContent value="past"><Text>Past contests go here.</Text></TabsContent>
    </Tabs>
  ),
};
