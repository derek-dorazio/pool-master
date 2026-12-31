import type { StoryObj } from "@storybook/react-vite";
import { MetricGrid, MetricTile } from "./metric-grid";
import { FactList } from "./fact-list";
import { Grid } from "./layout";
import { StatStrip } from "./stat-strip";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/MetricGrid",
  component: MetricGrid,
  args: {
    children: (
      <>
        <MetricTile label="Members" value="24" />
        <MetricTile helperText="2 live" label="Contests" value="5" />
        <MetricTile label="Championships" value="3" />
      </>
    ),
  },
  parameters: {
    inventory: [
      {
        piece: { MetricGrid },
        kind: "primitive",
        job: "A page's headline numbers, each a figure over its label (MetricTile).",
        useWhen: "A page leads with a few numbers that stand alone.",
        notWhen: [
          { when: "it is a pick screen's progress in one line", use: { StatStrip } },
          { when: "they are labels beside values", use: { FactList } },
          { when: "they are tiles of content, not numbers", use: { Grid } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof MetricGrid>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Four short figures on one line, two across on a phone. */
export const FourAcross: Story = {
  args: { columns: 4, children: ["Gold", "Silver", "Bronze", "Total"].map((label, at) => <MetricTile key={label} label={label} value={at + 1} />) },
};
/** Six on one line, three across on a phone. */
export const SixAcross: Story = {
  args: { columns: 6, children: ["1st", "2nd", "3rd", "4th", "5th", "6th"].map((label, at) => <MetricTile key={label} label={label} value={at + 1} />) },
};
