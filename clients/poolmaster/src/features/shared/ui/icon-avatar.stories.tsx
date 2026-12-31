import type { StoryObj } from "@storybook/react-vite";
import { Flag } from "lucide-react";
import { IconAvatar } from "./icon-avatar";
import { Icon } from "./icon";
import { IconPalette } from "./icon-palette";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/IconAvatar",
  component: IconAvatar,
  args: { children: <Flag aria-hidden size={20} />, label: "Golf" },
  parameters: {
    inventory: [
      {
        piece: { IconAvatar },
        kind: "primitive",
        job: "An icon in a rounded square, such as a league's icon.",
        useWhen: "A league or other thing is shown by its icon.",
        notWhen: [
          { when: "it is a decorative icon in a line of text", use: { Icon } },
          { when: "an icon is being chosen", use: { IconPalette } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof IconAvatar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Tones: Story = {
  render: (args) => (
    <div className="flex gap-3">
      <IconAvatar {...args} tone="default" />
      <IconAvatar {...args} tone="inverse" />
      <IconAvatar {...args} tone="muted" />
      <IconAvatar {...args} selected />
    </div>
  ),
};

export const Sizes: Story = {
  render: (args) => (
    <div className="flex items-center gap-3">
      <IconAvatar {...args} size="sm" />
      <IconAvatar {...args} size="md" />
      <IconAvatar {...args} size="lg" />
    </div>
  ),
};
