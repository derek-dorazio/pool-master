import type { StoryObj } from "@storybook/react-vite";
import { CircleAlert, Trophy } from "lucide-react";
import { Icon } from "./icon";
import { Text } from "./text";
import { ChoiceMark } from "./choice-mark";
import { IconAvatar } from "./icon-avatar";
import { TrophyMark } from "./trophy-mark";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Icon",
  component: Icon,
  args: { icon: Trophy, size: 20 },
  parameters: {
    inventory: [
      {
        piece: { Icon },
        kind: "primitive",
        job: "A decorative icon in one of the theme's text colours (`tone`) at a `size` in pixels, hidden from screen readers.",
        useWhen: "An icon beside words that already name it.",
        notWhen: [
          { when: "it is an icon in its rounded square, such as a league's", use: { IconAvatar } },
          { when: "it marks a choice", use: { ChoiceMark } },
          { when: "it would be the only way a fact is said, above all in the yellow `accent` tone", use: { Text } },
          { when: "it is a trophy", use: { TrophyMark } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Icon>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Tones: Story = {
  render: (args) => (
    <div className="flex gap-4">
      <Icon {...args} tone="default" />
      <Icon {...args} tone="muted" />
      <Icon {...args} tone="accent" />
      <Icon {...args} icon={CircleAlert} tone="danger" />
    </div>
  ),
};

/** `inline` sits an icon in a line of text. */
export const Inline: Story = {
  render: (args) => <Text as="p"><Icon {...args} inline size={16} />Champion 2025</Text>,
};
