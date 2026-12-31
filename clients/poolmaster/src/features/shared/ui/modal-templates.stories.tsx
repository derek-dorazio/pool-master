import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./button";
import { FormField, Input } from "./form-field";
import { ConfirmDialog, type ConfirmDialogProps, DetailEditModal, FormModal, ReadOnlyDetailModal } from "./modal-templates";
import { Text } from "./text";
import { Button as ActionButton } from "./action-button";
import { DetailsPeek } from "./details-peek";
import { ExpandableRow } from "./expandable-row";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Dialogs/FormModal",
  component: FormModal,
  args: {
    children: (
      <>
        <FormField label="Team name"><Input defaultValue="Weekend Warriors" /></FormField>
        <FormField label="Short name"><Input defaultValue="WW" /></FormField>
      </>
    ),
    onCancel: () => undefined,
    onOpenChange: () => undefined,
    onSave: () => undefined,
    open: true,
    saveLabel: "Save",
    title: "Edit team",
  },
  parameters: {
    inventory: [
      {
        piece: { ConfirmDialog },
        kind: "composite",
        job: "Yes or no before an action that cannot be undone, with type-to-confirm when asked for.",
        useWhen: "A shared piece asks a question itself. The one place a page still opens it is a row action that removes or ends something, until a menu row takes its write. A page's own button never draws one.",
        notWhen: [
          { when: "a page's action must ask first: state `asks` on its write", use: { Button: ActionButton } },
          { when: "there is something to fill in", use: { FormDialog } },
        ],
      },
      {
        piece: { FormModal },
        kind: "composite",
        job: "Leaving: the dialog form before FormDialog. Its callers move as each area is rebuilt.",
        useWhen: "Never in new code.",
        notWhen: [
          { when: "a form is needed in a dialog", use: { FormDialog } },
        ],
      },
      {
        piece: { ReadOnlyDetailModal },
        kind: "composite",
        job: "A look-only dialog: a record's details, a sentence on why an action is not available, or a whole page shown unboxed.",
        useWhen: "A record is opened from a list only to be read, and is more than a peek holds.",
        notWhen: [
          { when: "it is a few facts about one thing in a list", use: { DetailsPeek } },
          { when: "it can be edited", use: { FormDialog } },
          { when: "it is a row's breakdown", use: { ExpandableRow } },
        ],
      },
      {
        piece: { DetailEditModal },
        kind: "composite",
        job: "A dialog that shows a thing's settings first and edits them on Edit, with DialogSection for its titled parts. Root admin only.",
        useWhen: "An existing root admin dialog that looks before it edits. No new screen starts here.",
        notWhen: [
          { when: "a member or commissioner screen edits a few fields", use: { FormDialog } },
          { when: "a member or commissioner screen edits more", use: { FormPage } },
          { when: "the dialog only shows", use: { ReadOnlyDetailModal } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FormModal>;

export default meta;
type Story = StoryObj<typeof meta>;

/** An edit of three fields or fewer. Saving closes it and shows a toast. */
export const Default: Story = {};
export const Failed: Story = { args: { errorMessage: "We couldn't save the team." } };

export const ReadOnlyDetail: StoryObj = {
  render: () => (
    <ReadOnlyDetailModal
      detailContent={<Text>Sent 2 minutes ago.</Text>}
      details={[{ id: "to", label: "To", value: "sam@example.com" }]}
      onCancel={() => undefined}
      onOpenChange={() => undefined}
      open
      title="Invitation"
    />
  ),
};

/** A look-only dialog with one action that changes nothing, such as checking a provider again. */
export const ReadOnlyWithAction: StoryObj = {
  render: () => (
    <ReadOnlyDetailModal
      action={{ label: "Check now", onClick: () => undefined }}
      detailContent={<Text>No Edit: the key and the rate are set in Terraform.</Text>}
      details={[
        { id: "status", label: "Status", value: "Up" },
        { id: "rate", label: "Requests a minute", value: 5 },
      ]}
      onCancel={() => undefined}
      onOpenChange={() => undefined}
      open
      title="BALLDONTLIE"
    />
  ),
};

function DetailEditDemo() {
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [days, setDays] = useState("3");
  return (
    <DetailEditModal
      editLabel="Change settings"
      facts={[
        { id: "status", label: "Status", value: "On" },
        { id: "auto-release", label: "Auto release", value: `${days} days before start` },
      ]}
      mode={mode}
      onCancel={() => setMode("view")}
      onCancelEdit={() => setMode("view")}
      onEdit={() => setMode("edit")}
      onOpenChange={() => undefined}
      onSave={() => setMode("view")}
      open
      saveLabel="Save"
      title={mode === "view" ? "MLB settings" : "MLB settings · Edit"}
    >
      <FormField label="Auto release (days before start)">
        <Input onChange={(event) => setDays(event.target.value)} value={days} />
      </FormField>
    </DetailEditModal>
  );
}

/** Settings open as facts with Close and Edit; Edit swaps in the form with Cancel and Save. */
export const DetailEdit: StoryObj = { render: () => <DetailEditDemo /> };

/** An open dialog in view mode whose buttons do nothing: what the view-only stories share. */
const VIEW_ONLY = {
  mode: "view",
  onCancel: () => undefined,
  onCancelEdit: () => undefined,
  onEdit: () => undefined,
  onOpenChange: () => undefined,
  onSave: () => undefined,
  open: true,
  saveLabel: "Save",
} as const;

/** A view with buttons of its own between Close and Edit, such as an email's Preview and Send me this email. */
export const DetailEditWithViewActions: StoryObj = {
  render: () => (
    <DetailEditModal
      editLabel="Change settings"
      facts={[
        { id: "audience", label: "Audience", value: "Members" },
        { id: "status", label: "Status", value: "On" },
      ]}
      {...VIEW_ONLY}
      title="Final results"
      viewActions={(
        <>
          <Button type="button" variant="secondary">Preview</Button>
          <Button type="button" variant="secondary">Send me this email</Button>
        </>
      )}
    >
      {null}
    </DetailEditModal>
  ),
};

/** A thing's dialog with a Details section and an Actions section, each action with its line and button. */
export const DetailEditWithActions: StoryObj = {
  render: () => (
    <DetailEditModal
      editLabel="Change settings"
      actions={[
        { id: "reset", name: "Reset password", description: "Emails them a link to set a new password.", control: <Button size="sm" variant="secondary">Reset password</Button> },
        { id: "deactivate", name: "Deactivate", description: "Signs them out and blocks sign-in. Reversible.", control: <Button size="sm" variant="danger">Deactivate</Button> },
      ]}
      facts={[
        { id: "email", label: "Email", value: "ana@example.com" },
        { id: "role", label: "Role", value: "Member" },
      ]}
      {...VIEW_ONLY}
      title="Ana Ruiz"
    >
      {null}
    </DetailEditModal>
  ),
};

const confirmArgs: ConfirmDialogProps = {
  confirmLabel: "Remove",
  description: "Sam Rivera loses access to this league. Their entries stay on the leaderboards.",
  onCancel: () => undefined,
  onConfirm: () => undefined,
  onOpenChange: () => undefined,
  open: true,
  title: "Remove Sam Rivera?",
  tone: "danger",
};

/** `ConfirmDialog`: yes or no before a destructive or irreversible action. */
export const ConfirmDanger: StoryObj = { render: () => <ConfirmDialog {...confirmArgs} /> };
export const ConfirmDefault: StoryObj = {
  render: () => <ConfirmDialog {...confirmArgs} confirmLabel="Release" description="Members can start making picks." title="Release the field?" tone="default" />,
};
export const ConfirmPending: StoryObj = { render: () => <ConfirmDialog {...confirmArgs} isPending pendingLabel="Removing" /> };
export const ConfirmTypeToConfirm: StoryObj = {
  render: () => (
    <ConfirmDialog
      {...confirmArgs}
      confirmationInput={{ expectedValue: "BIGDAWGS", label: "League code", onChange: () => undefined, value: "BIG" }}
      confirmLabel="Delete league"
      description="Big Dawgs and all its contests are deleted for good."
      title="Delete Big Dawgs?"
    />
  ),
};
export const ConfirmFailed: StoryObj = {
  render: () => <ConfirmDialog {...confirmArgs} error="Sam Rivera is the league's last commissioner, so they can't be removed." />,
};

/** How it works, behind one (?) after the title. */
export const WithHelp: Story = { args: { help: { label: "About team names", testId: "story-dialog-help", text: "Everyone in the league sees it." } } };
