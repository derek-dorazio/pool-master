import type { Meta, StoryObj } from "@storybook/react-vite";
import { CancelButton, CloseButton, RetryButton, SaveButton } from "./frame-buttons";

/**
 * The standard buttons only a frame places: a form or dialog draws Save and Cancel, a read-only
 * dialog draws Close, an error line draws Try again. A page never imports these.
 */
const meta = {
  title: "Primitives/Frame buttons",
  component: SaveButton,
} satisfies Meta<typeof SaveButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const DefaultWords: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <CancelButton />
      <SaveButton />
      <CloseButton />
      <RetryButton />
      <RetryButton inLine />
    </div>
  ),
};

/** What a dialog's footer looks like while its write runs: Cancel off, Save busy with the same word. */
export const WhileSaving: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <CancelButton disabled />
      <SaveButton busy />
    </div>
  ),
};

export const SaveNotYetPossible: Story = { args: { disabled: true } };

/** The action of a question that destroys or removes, with the verb as its word. */
export const ConfirmingSomethingOneWay: Story = { args: { label: "Withdraw", tone: "danger" } };
