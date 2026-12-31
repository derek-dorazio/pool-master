import type { StoryObj } from "@storybook/react-vite";
import { StatStrip } from "./stat-strip";
import { MetricGrid } from "./metric-grid";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/StatStrip",
  component: StatStrip,
  args: {
    items: [
      { label: "Picked", value: "9 of 14" },
      { label: "Points", value: "0" },
      { label: "Max", value: "14" },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { StatStrip },
        kind: "primitive",
        job: "A pick screen's progress in one line: two or three labelled numbers, no helper text.",
        useWhen: "How far an entry is on its pick screen (\"Picked 9 of 14 · Points 0 · Max 14\").",
        notWhen: [
          { when: "they are a page's headline numbers that stand alone", use: { MetricGrid } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof StatStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PickEm: Story = {};
export const Survivor: Story = { args: { items: [{ label: "Your pick", value: "KC" }, { label: "Status", value: "In" }] } };
export const Squares: Story = { args: { items: [{ label: "Your boxes", value: "5 of 10" }, { label: "Numbers", value: "After the board fills" }] } };
