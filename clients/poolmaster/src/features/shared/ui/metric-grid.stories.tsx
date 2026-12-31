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
