import type { StoryObj } from "@storybook/react-vite";
import { OneLineRow } from "./one-line-row";
import { Row } from "./layout";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const dots = (count: number) => Array.from({ length: count }, (_, index) => ({
  key: String(index),
  node: <span className="block h-5 w-5 rounded-full bg-muted" />,
}));

const meta = {
  title: "Content/OneLineRow",
  component: OneLineRow,
  args: { itemPx: 24, items: dots(11), label: "On eleven sports" },
  decorators: [(Story) => <div className="w-44 rounded-lg border border-border p-2"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { OneLineRow },
        kind: "primitive",
        job: "Small icons capped at one line, with \"+N\" for the rest.",
        useWhen: "A row of small icons must never wrap.",
        notWhen: [
          { when: "the things may wrap onto more lines", use: { Row } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof OneLineRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Eleven icons in a phone tile's width: as many as fit, then "+N". */
export const Capped: Story = {};

/** A few icons: they all fit, with no "+N". */
export const AllFit: Story = { args: { items: dots(3), label: "On three sports" } };
