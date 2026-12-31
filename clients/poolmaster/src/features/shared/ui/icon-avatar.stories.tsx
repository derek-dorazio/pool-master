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
      <IconAvatar label="Golf" tone="default"><Flag aria-hidden size={20} /></IconAvatar>
      <IconAvatar label="Golf" tone="inverse"><Flag aria-hidden size={20} /></IconAvatar>
      <IconAvatar label="Golf" tone="muted"><Flag aria-hidden size={20} /></IconAvatar>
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

/** A team's own colours, given as its theme. */
export const Themes: Story = {
  render: () => (
    <div className="flex gap-3">
      {(["candy", "field", "midnight", "ocean", "sunset"] as const).map((theme) => (
        <IconAvatar key={theme} label={theme} theme={theme}><Flag aria-hidden size={20} /></IconAvatar>
      ))}
    </div>
  ),
};
