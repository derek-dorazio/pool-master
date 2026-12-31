import type { Meta, StoryObj } from "@storybook/react-vite";
import { OnOffBadge } from "./on-off-badge";

const meta = {
  title: "Content/OnOffBadge",
  component: OnOffBadge,
  args: { on: true },
} satisfies Meta<typeof OnOffBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BothWays: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <OnOffBadge on />
      <OnOffBadge on={false} />
      <OnOffBadge on words={{ on: "Shown", off: "Hidden" }} />
      <OnOffBadge on={false} words={{ on: "Shown", off: "Hidden" }} />
    </div>
  ),
};
