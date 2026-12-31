import type { StoryObj } from "@storybook/react-vite";
import { CancelButton, CloseButton, RetryButton, SaveButton } from "./frame-buttons";
import { Button } from "./action-button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import type { GalleryMeta } from "../../../../.storybook/inventory";

/**
 * The standard buttons only a frame places: a form or dialog draws Save and Cancel, a read-only
 * dialog draws Close, an error line draws Try again. A page never imports these.
 */
const meta = {
  title: "Primitives/Frame buttons",
  component: SaveButton,
  parameters: {
    inventory: [
      {
        piece: { SaveButton },
        kind: "primitive",
        job: "Save, Cancel, Close and Try again as the frames draw them (with CancelButton, CloseButton and RetryButton). Not exported to pages.",
        useWhen: "Building a shared frame in shared/ui that places its own buttons.",
        notWhen: [
          { when: "a page needs a form's Save and Cancel in a dialog", use: { FormDialog } },
          { when: "a page needs a form's Save and Cancel on a page", use: { FormPage } },
          { when: "a page needs a button that saves at once", use: { Button } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SaveButton>;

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
