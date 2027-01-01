import type { StoryObj } from "@storybook/react-vite";
import { actionOf } from "./action-of";
import { sampleDeletes, sampleReminds, sampleRemoves, sampleRequest } from "@/test/action-gallery-sample";
import { ActionSlot } from "./action-slot";
import { EmptyState } from "./state";
import { Notice } from "./notice";
import { PageHeader } from "./page-header";
import { RowActionsMenu } from "./row-actions-menu";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { Stack } from "./layout";
import { refusalOf } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const view = actionOf.goes({ label: "View contest", to: "/contests/masters-pool" });
const edit = actionOf.edit({ label: "Edit rules", to: "/contests/masters-pool/rules" });
const remind = actionOf.runs({ label: "Send reminder", action: { write: sampleReminds, request: sampleRequest }, testId: "gallery-remind" });
const remove = actionOf.remove({ action: { write: sampleRemoves, request: sampleRequest }, testId: "gallery-remove" });
const deletes = actionOf.delete({ action: { write: sampleDeletes, request: sampleRequest }, testId: "gallery-delete" });

const meta = {
  title: "Actions/ActionSlot",
  component: ActionSlot,
  args: { actions: [remind, edit], place: "header" },
  parameters: {
    inventory: [
      {
        piece: { ActionSlot },
        kind: "composite",
        job: "Draws a slot's `actionOf` data for the shared piece that has the slot, and decides what a page used to: the size from the place, the order (the main action is listed first and drawn last; a remove or a delete is never the main one and is drawn first), and the fold. Up to two actions are their standard buttons; more than two keep the main one and fold the rest into the \"⋯\" menu, and so does a section row's second action on a phone. A folded action asks, runs, says why the API refuses it and reports as its button would.",
        useWhen: "You are building or changing a shared piece that has an action slot. A page never draws it: it gives the piece's slot its `actionOf` data.",
        notWhen: [
          { when: "the actions are a list row's quick actions with nothing shown in the row", use: { RowActionsMenu } },
        ],
        builtFrom: [{ RowActionsMenu }],
      },
    ],
  },
} satisfies GalleryMeta<typeof ActionSlot>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two actions, as a page header draws them: the main one is listed first and drawn last. */
export const TwoActions: Story = {};

/** Three or more: the main action stays a button and the rest fold into "⋯", where each still asks, runs and reports. */
export const MoreThanTwoFold: Story = { args: { actions: [remind, edit, view, remove, deletes] } };

/** The same data in each piece that has a slot. Each piece names its own place; the page passes only the actions. */
export const InEachPiece: Story = {
  render: () => (
    <Stack gap="section">
      <PageHeader actions={[remind, edit]} title="Masters Pool" />
      <Notice action={edit} title="Picks close Thursday at 7:00 AM">The rules can still change until then.</Notice>
      <SectionCard title="Teams" trailing={[actionOf.create({ label: "Create team", to: "/teams/new" })]}>
        <SectionRows>
          <SectionRow actions={[view, remove]} facts="2 entries" name="Big Dawgs" />
          <SectionRow actions={[view, edit, remove]} facts="1 entry" name="Fairway Frank" />
          <SectionRow actions={[actionOf.runs({ label: "Send reminder", action: { write: sampleReminds, request: sampleRequest }, refusal: refusalOf("EntryReminderBlock", "ENTRIES_CLOSED", { when: null }) })]} facts="1 entry" name="Bogey Brigade" />
        </SectionRows>
      </SectionCard>
      <EmptyState action={actionOf.create({ label: "Create contest", to: "/contests/new" })} body="Create one to get your league playing." title="No contests yet" />
    </Stack>
  ),
};

/** At a phone's width a section row keeps its main action as a button and folds its second into "⋯". */
export const OnAPhone: Story = {
  ...InEachPiece,
  globals: { viewport: { value: "phone", isRotated: false } },
};
