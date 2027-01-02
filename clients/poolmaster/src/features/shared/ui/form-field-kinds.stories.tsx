import type { StoryObj } from "@storybook/react-vite";
import { z } from "zod";
import { gallerySaves } from "@/test/form-gallery-sample";
import { FormDialog } from "./form-dialog";
import { FormChecks, FormChoice, FormEmails, FormLines, LockedValue } from "./form-field-kinds";
import { FormPage } from "./form-page";
import { refusalOf } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// Stands in for a generated request schema.
const zSetUpRequest = z.object({
  covers: z.enum(["WEEK", "SEASON", "PLAYOFFS"]),
  pickStyle: z.enum(["STRAIGHT", "SPREAD"]),
  reminders: z.array(z.enum(["OPENS", "CLOSES", "RESULTS"])),
  invites: z.array(z.email()).min(1).max(20),
  timeZone: z.string().min(1),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
});
// In an app these rows, with what is refused or locked and why, come from an API read.
const COVERS = [
  { value: "WEEK", label: "One week", description: "Every game of one week." },
  { value: "SEASON", label: "Whole season", description: "Every week, one board." },
  { value: "PLAYOFFS", label: "Playoffs", refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED") },
] as const;
const PICK_STYLES = [{ value: "STRAIGHT", label: "Straight up" }, { value: "SPREAD", label: "Against the spread" }] as const;
const REMINDERS = [{ value: "OPENS", label: "When picks open" }, { value: "CLOSES", label: "Before picks close" }, { value: "RESULTS", label: "When results are in", locked: "Results emails always go out." }] as const;
const SCORINGS = [{ value: "STANDARD", label: "Standard" }, { value: "CONFIDENCE", label: "Confidence points" }] as const;

/**
 * The kinds that show a group: a choice as cards and as segments, a set of ticks, many emails in
 * one box, a time zone, and a value the API has locked. Paste "ann@example.com, nope" into
 * Invite people and press the button.
 */
function GroupFieldKinds() {
  return (
    <FormDialog
      creates="Create contest"
      fields={(field) => [
        field.choice("covers", { label: "Covers", look: "cards", options: COVERS }),
        field.choice("pickStyle", { label: "Pick style", options: PICK_STYLES }),
        field.checks("reminders", { label: "Reminders", options: REMINDERS }),
        field.emails("invites", { label: "Invite people", helperText: "Separate addresses with a comma or a space." }),
        field.timeZone("timeZone", { label: "Time zone" }),
        field.select("scoring", { label: "Scoring", options: SCORINGS, locked: "Entries are in, so scoring cannot change." }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "league-1" }, body: values })}
      schema={zSetUpRequest}
      size="lg"
      testId="group-kinds"
      title="Group field kinds"
      values={{ covers: "WEEK", pickStyle: "STRAIGHT", reminders: ["OPENS", "RESULTS"], invites: ["ann@example.com", "bo@example.com"], timeZone: "America/New_York", scoring: "CONFIDENCE" }}
      write={gallerySaves}
    />
  );
}

const zSendOnlyTo = z.object({ sendOnlyTo: z.array(z.string().max(254).regex(/^[^\s@]*@[A-Za-z0-9.-]+$/)).max(100) });

/** A list of short texts, one a line. */
function LinesKind() {
  return (
    <FormDialog
      fields={(field) => [field.lines("sendOnlyTo", { label: "Only send to", help: "One address or domain a line: ann@example.com, or @example.com for everyone there." })]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "email" }, body: values })}
      schema={zSendOnlyTo}
      testId="lines"
      title="Email settings"
      values={{ sendOnlyTo: ["ann@example.com", "@example.org"] }}
      write={gallerySaves}
    />
  );
}

const meta = {
  title: "Forms/Group field kinds",
  component: GroupFieldKinds,
  parameters: {
    inventory: [
      {
        piece: { FormChoice },
        kind: "primitive",
        job: "What field.choice draws: one of a few as a row of segments, or a card each. Drawn by the form; not exported to pages.",
        useWhen: "Never on a screen. A screen names the kind in a frame's fields.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
      {
        piece: { FormChecks },
        kind: "primitive",
        job: "What field.checks draws: any number of a list, a tick each. Drawn by the form; not exported to pages.",
        useWhen: "Never on a screen. A screen names the kind in a frame's fields.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
      {
        piece: { FormEmails },
        kind: "primitive",
        job: "What field.emails draws: many email addresses in one box, an item each. Drawn by the form; not exported to pages.",
        useWhen: "Never on a screen. A screen names the kind in a frame's fields.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
      {
        piece: { FormLines },
        kind: "primitive",
        job: "What field.lines draws: a list of short texts a person types or pastes, one a line, a refused entry named. Drawn by the form; not exported to pages.",
        useWhen: "Never on a screen. A screen names the kind in a frame's fields, for a list of short text entries; never for numbers, people's emails or a list of rows with parts.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
      {
        piece: { LockedValue },
        kind: "primitive",
        job: "What a field with locked draws: its value as fixed text behind a lock. Drawn by the form; not exported to pages.",
        useWhen: "Never on a screen. A screen names the kind in a frame's fields.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof GroupFieldKinds>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A choice as cards and as segments, ticks with one locked, many emails, a time zone and a locked value. */
export const GroupKinds: Story = {};
/** The same on a phone: each press target is at least 44px high. */
export const OnAPhone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };
/** `lines`: add "not an address" on a line of its own and press Save. The message names it; add a second and it counts the rest. */
export const Lines: Story = { render: () => <LinesKind /> };
