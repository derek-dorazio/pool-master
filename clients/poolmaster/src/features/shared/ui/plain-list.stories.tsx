import type { StoryObj } from "@storybook/react-vite";
import { ConfirmDialog } from "./modal-templates";
import { Notice } from "./notice";
import { PlainList } from "./plain-list";
import { Tile } from "./tile";
import { CheckList } from "./check-list";
import { DataGrid } from "./data-grid";
import { FactList } from "./fact-list";
import { NumberedSteps } from "./numbered-steps";
import { SectionCard } from "./section-card";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const RULES = ["Pick a winner in every game.", "Later rounds count for more.", "Picks close when the first game starts."];

const meta = {
  title: "Content/PlainList",
  component: PlainList,
  args: { items: RULES },
  parameters: {
    inventory: [
      {
        piece: { PlainList },
        kind: "primitive",
        job: "A short list of plain lines, in the colour of the text around it.",
        useWhen: "Two to about eight lines: rules, what a change will do, findings in a dialog.",
        notWhen: [
          { when: "each line is a label and a value", use: { FactList } },
          { when: "each line is met or not met", use: { CheckList } },
          { when: "the lines open or act", use: { SectionCard } },
          { when: "the steps are what the page is about", use: { NumberedSteps } },
          { when: "the lines are records that can grow without limit", use: { DataGrid } },
          { when: "there is one line", use: { Text } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof PlainList>;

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
