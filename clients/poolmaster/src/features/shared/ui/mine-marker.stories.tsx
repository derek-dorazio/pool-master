import type { Meta, StoryObj } from "@storybook/react-vite";
import { InlinePair } from "./layout";
import { MineMarker } from "./mine-marker";
import { Text } from "./text";

const meta = {
  title: "Content/MineMarker",
  component: MineMarker,
} satisfies Meta<typeof MineMarker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BesideAName: Story = {
  render: () => (
    <InlinePair>
      <Text variant="strong">Casey Crushers</Text>
      <MineMarker />
    </InlinePair>
  ),
};
