import type { StoryObj } from "@storybook/react-vite";
import { DialogActions } from "./dialog-actions";
import { Button } from "./action-button";
import { FormDialog } from "./form-dialog";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Dialogs/DialogActions",
  component: DialogActions,
  args: { actionLabel: "Save", cancelLabel: "Cancel", isPending: false, onAction: () => undefined, onCancel: () => undefined },
  decorators: [(Story) => <div className="flex justify-end gap-2"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { DialogActions },
        kind: "primitive",
        job: "The footer of the older dialog templates: Cancel, then the one action, both held while it runs.",
        useWhen: "Inside a shared dialog template in shared/ui.",
        notWhen: [
          { when: "a page needs a form in a dialog, which places its own buttons", use: { FormDialog } },
          { when: "a page's action must ask first: state `asks` on its write", use: { Button } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof DialogActions>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The one dialog footer that `ConfirmDialog` and `FormModal` share. */
export const Default: Story = {};
export const Danger: Story = { args: { actionLabel: "Delete", tone: "danger" } };
export const Pending: Story = { args: { isPending: true, pendingLabel: "Saving" } };
