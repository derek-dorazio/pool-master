import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConfirmDialog } from "./modal-templates";
import { Notice } from "./notice";
import { PlainList } from "./plain-list";
import { Tile } from "./tile";

const RULES = ["Pick a winner in every game.", "Later rounds count for more.", "Picks close when the first game starts."];

const meta = {
  title: "Content/PlainList",
  component: PlainList,
  args: { items: RULES },
} satisfies Meta<typeof PlainList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Bullets: Story = {};
export const Numbers: Story = { args: { marker: "number" } };
export const NoMarker: Story = { args: { items: ["Big Dawgs", "Birdie Hunters", "Casey Crushers"], marker: "none" } };
export const Dense: Story = { args: { dense: true } };

/** It takes the colour around it. */
export const InsideANotice: Story = {
  render: (args) => <Notice title="Two games need a look" tone="danger"><PlainList {...args} items={["Week 3 has no lock time.", "The final has no teams."]} /></Notice>,
};
export const OnANavyPanel: Story = { render: (args) => <Tile variant="inverse"><PlainList {...args} /></Tile> };
export const InsideADialog: Story = {
  render: (args) => (
    <ConfirmDialog confirmLabel="Release" onCancel={() => undefined} onConfirm={() => undefined} onOpenChange={() => undefined} open title="Release the draft?">
      <PlainList {...args} />
    </ConfirmDialog>
  ),
};
