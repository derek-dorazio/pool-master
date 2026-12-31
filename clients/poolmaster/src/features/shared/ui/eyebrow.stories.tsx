import type { StoryObj } from "@storybook/react-vite";
import { Layers } from "lucide-react";
import { Eyebrow } from "./eyebrow";
import { Heading } from "./heading";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Eyebrow",
  component: Eyebrow,
  args: { children: "This weekend" },
  parameters: {
    inventory: [
      {
        piece: { Eyebrow },
        kind: "primitive",
        job: "The small uppercase line over a title: a card's kind, an admin area's name, a menu group.",
        useWhen: "A short line sits over a title.",
        notWhen: [
          { when: "it is the title itself", use: { Heading } },
          { when: "it is any other text", use: { Text } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Eyebrow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Accent: Story = {};
export const Muted: Story = { args: { tone: "muted" } };
export const Inverse: Story = {
  args: { tone: "inverse" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};
/** An icon before the words, for a kind that has one. */
export const WithIcon: Story = { args: { children: "Tiered picks", icon: Layers } };
