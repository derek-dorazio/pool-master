import type { StoryObj } from "@storybook/react-vite";
import { apiWrite } from "@/lib/api-writes";
import { writingRow } from "./row-action";
import { RowActionsMenu } from "./row-actions-menu";
import { Button } from "./action-button";
import { DropdownMenu } from "./dropdown-menu";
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
      { label: "Open to league", onSelect: () => undefined },
      { label: "Delete", onSelect: () => undefined, tone: "danger" },
    ],
    label: "Actions for Masters Pool",
  },
  parameters: {
    inventory: [
      {
        piece: { RowActionsMenu },
        kind: "composite",
        job: "A row's quick actions behind \"⋯\": things done or opened from the list without leaving it. A row that saves is made with `writingRow` and takes the write a `Button` takes: it asks first when the write asks, stays open with the row busy until a write that asks nothing lands, and says how it went. A `danger` row takes only a write that asks.",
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
 * Rows that save, made with `writingRow`: each takes the `action` a `Button` takes. "Resend"
 * asks nothing, so the menu stays open with the row busy until it lands. "Cancel invite" asks:
 * the menu closes for the question, and the keyboard's place returns to the "⋯" after it. A
 * `danger` row takes only a write that asks.
 */
export const RowsThatSave: Story = {
  args: {
    actions: [
      { label: "Copy link", onSelect: () => undefined },
      writingRow({ action: { write: resends, request }, label: "Resend", testId: "gallery-row-resend" }),
      writingRow({ action: { write: cancelsInvite, request }, label: "Cancel invite", testId: "gallery-row-cancel", tone: "danger" }),
    ],
    label: "Actions for sam@example.com",
  },
};
