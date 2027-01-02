import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { apiWrite } from "@/lib/api-writes";
import { actionOf } from "./action-of";
import { RowActionsMenu } from "./row-actions-menu";
import { Button } from "./action-button";
import { DropdownMenu } from "./dropdown-menu";
import { refusalOf } from "./refusal";
import { ReadOnlyDetailModal } from "./modal-templates";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Request = { path: { invitationId: string } };
const request: Request = { path: { invitationId: "invite-1" } };
const lands = () => ({ mutationFn: () => new Promise<{ success: true }>((resolve) => { setTimeout(() => resolve({ success: true }), 1500); }) });

// The gallery has no API: these stand in for a feature's write definitions, and answer by a timer.
const resends = apiWrite<{ success: true }, Request>(lands, {
  invalidates: () => [],
  saved: () => ({ title: "Invite sent again to sam@example.com", tone: "success" }),
  log: { feature: "gallery", action: "gallery.resend" },
});
const cancelsInvite = apiWrite<{ success: true }, Request>(lands, {
  invalidates: () => [],
  saved: () => ({ title: "Invite to sam@example.com cancelled", tone: "success" }),
  asks: {
    title: () => "Cancel this invite?",
    sentence: () => "The link sent to sam@example.com will stop working.",
    confirmLabel: "Cancel invite",
    cancelLabel: "Keep it",
    tone: "danger",
  },
  log: { feature: "gallery", action: "gallery.cancel" },
});

const meta = {
  title: "Navigation/RowActionsMenu",
  component: RowActionsMenu,
  args: {
    actions: [
      actionOf.goes({ label: "View contest", to: "/contests/masters-pool" }),
      actionOf.edit({ label: "Edit rules", opens: () => undefined }),
    ],
    label: "Actions for Masters Pool",
  },
  parameters: {
    inventory: [
      {
        piece: { RowActionsMenu },
        kind: "composite",
        job: "A row's quick actions behind \"⋯\": things done or opened from the list without leaving it. Its rows are the actions a slot takes, made with `actionOf`. A row that saves takes the write a `Button` takes: it asks first when the write asks, stays open with the row busy until a write that asks nothing lands, and says how it went. A remove or a delete takes only a write that asks. A refused write that reads its list again closes its question and says why in the app-level message, since the row may go. When a grid's row goes, the keyboard moves to the next row's menu. A row that cannot be chosen now stays in the menu and says why.",
        useWhen: "A row in a grid or list has actions of its own.",
        notWhen: [
          { when: "the menu is not about a row", use: { DropdownMenu } },
          { when: "it is the page's one main action", use: { Button } },
        ],
        builtFrom: [{ DropdownMenu }],
      },
    ],
  },
} satisfies GalleryMeta<typeof RowActionsMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The "⋯" at a list row's end, holding the row's quick actions. */
export const Default: Story = {};

/**
 * Rows that save, made with `actionOf.runs` and `actionOf.remove`: each takes the `action` a `Button` takes. "Resend"
 * asks nothing, so the menu stays open with the row busy until it lands. "Cancel invite" asks:
 * the menu closes for the question, and the keyboard's place returns to the "⋯" after it. A
 * remove takes only a write that asks. "Copy link" cannot be chosen and says why.
 */
export const RowsThatSave: Story = {
  args: {
    actions: [
      actionOf.opens({ label: "Copy link", opens: () => undefined, refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE") }),
      actionOf.runs({ action: { write: resends, request }, label: "Resend", testId: "gallery-row-resend" }),
      actionOf.remove({ action: { write: cancelsInvite, request }, label: "Cancel invite", testId: "gallery-row-cancel" }),
    ],
    label: "Actions for sam@example.com",
  },
};

function RowThatOpensADialog() {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <RowActionsMenu
        actions={[actionOf.opens({ label: "Details", opens: () => setIsOpen(true), testId: "gallery-row-details" })]}
        label="Actions for Masters Pool"
        testId="gallery-row-actions"
      />
      <ReadOnlyDetailModal
        details={[{ id: "closes", label: "Entries close", value: "Thursday at 7:00 AM ET" }]}
        onCancel={() => setIsOpen(false)}
        onOpenChange={setIsOpen}
        open={isOpen}
        title="Masters Pool"
      />
    </>
  );
}

/**
 * A row that opens a dialog of the page's (`actionOf.opens`, `actionOf.edit`). When the dialog
 * closes, the keyboard's place is the row's "⋯": the menu row that opened it is gone by then.
 */
export const OpensADialog: Story = { render: () => <RowThatOpensADialog /> };
