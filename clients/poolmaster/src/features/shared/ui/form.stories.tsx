import type { StoryObj } from "@storybook/react-vite";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { gallerySaves } from "@/test/form-gallery-sample";
import { FormDialog } from "./form-dialog";
import { useFormEngine } from "./form";
import { FormPage } from "./form-page";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// The gallery has no API: this stands in for a generated request schema.
const zCreateTeamRequest = z.object({
  name: z.string().min(1).max(20),
  motto: z.string().max(30).optional(),
  iconKey: z.enum(["STAR", "FLAG"]),
});
type Request = { path: { leagueId: string }; body: z.output<typeof zCreateTeamRequest> };

const neverAnswers = apiWrite<{ ok: true }, Request>(() => ({ mutationFn: () => new Promise<{ ok: true }>(() => undefined) }), {
  invalidates: () => [],
  log: { feature: "gallery", action: "gallery.save" },
});
const ICONS = [{ key: "STAR", label: "Star" }, { key: "FLAG", label: "Flag" }] as const;
const GLYPHS = { STAR: "★", FLAG: "⚑" } as const;

function FieldKinds({ motto, name }: { motto: string; name: string }) {
  return (
    <FormDialog
      fields={(field) => [
        field.text("name", { label: "Team name", help: "Shown on every leaderboard." }),
        field.longText("motto", { label: "Motto", helperText: "Shown under the team's name." }),
        field.icon("iconKey", { label: "Team icon", options: ICONS, drawIcon: (key) => <span aria-hidden className="text-2xl">{GLYPHS[key]}</span> }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { leagueId: "league-1" }, body: values })}
      schema={zCreateTeamRequest}
      size="lg"
      testId="field-kinds"
      title="The form's field kinds"
      values={{ name, motto, iconKey: "STAR" }}
      write={neverAnswers}
    />
  );
}

// Stands in for a generated request schema: the limits and the choices are the API's.
const zSignUpRequest = z.object({
  email: z.email(),
  inviteCode: z.string().min(4).max(8).optional(),
  password: z.string().min(8),
  timeFormat: z.enum(["H12", "H24"]),
  entriesPerMember: z.number().int().min(1).max(5),
  allowsLateEntries: z.boolean(),
});
const TIME_FORMATS = [{ value: "H12", label: "12-hour" }, { value: "H24", label: "24-hour" }] as const;

/**
 * The kinds added for sign-in and settings screens, in a dialog that creates: its button is on
 * from the start under the create word. Try a bad email, two passwords that differ, 9 entries.
 */
function MoreFieldKinds() {
  return (
    <FormDialog
      creates="Create account"
      fields={(field) => [
        field.text("email", { label: "Email", as: "email" }),
        field.text("inviteCode", { label: "Invite code", as: "code", helperText: "From your commissioner's invite." }),
        field.password("password", { label: "Password", autoComplete: "new-password", confirm: { label: "Confirm password" } }),
        field.select("timeFormat", { label: "Time format", options: TIME_FORMATS }),
        field.number("entriesPerMember", { label: "Entries per member" }),
        field.yesNo("allowsLateEntries", { label: "Allow late entries", helperText: "Members can enter after the first game starts." }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "league-1" }, body: values })}
      schema={zSignUpRequest}
      size="lg"
      testId="more-kinds"
      title="More field kinds"
      values={{ email: "", inviteCode: "", password: "", timeFormat: "H12", entriesPerMember: 1, allowsLateEntries: false }}
      write={gallerySaves}
    />
  );
}

// Stands in for a generated request schema.
const zSetUpRequest = z.object({
  covers: z.enum(["WEEK", "SEASON", "PLAYOFFS"]),
  pickStyle: z.enum(["STRAIGHT", "SPREAD"]),
  reminders: z.array(z.enum(["OPENS", "CLOSES", "RESULTS"])),
  invites: z.array(z.email()).min(1).max(20),
  timeZone: z.string().min(1),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
});
// In an app these rows, with what is unavailable or locked and why, come from an API read.
const COVERS = [
  { value: "WEEK", label: "One week", description: "Every game of one week." },
  { value: "SEASON", label: "Whole season", description: "Every week, one board." },
  { value: "PLAYOFFS", label: "Playoffs", unavailable: "The playoffs have started." },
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

/**
 * The field kinds the form has, each made by the builder a frame hands to `fields`: `text` (with
 * its `email` and `code` looks), `longText`, `icon`, `password`, `select`, `number`, `yesNo`, `choice`, `checks`, `emails` and
 * `timeZone`. Any field but an icon can be `locked` with the API's reason. A field that the API's schema leaves optional says "(optional)"
 * by itself, and every message is built from the field's label and the schema's limit.
 */
const meta = {
  title: "Forms/Field kinds and messages",
  component: FieldKinds,
  parameters: {
    inventory: [
      {
        piece: { useFormEngine },
        kind: "composite",
        job: "The form engine behind every form frame: field kinds as data, checks from the API's schema, the words of each message. Not exported to pages.",
        useWhen: "Building a form frame in shared/ui, or adding a field kind every frame then offers.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FieldKinds>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The three kinds, filled in. */
export const Kinds: Story = { args: { name: "Big Dawgs", motto: "" } };
/** Type a space in the motto and press Save: the name says it is required and the motto says its limit, each under its field. */
export const WrongFields: Story = { args: { name: "", motto: "A motto that runs on far past what the league allows" } };
/** Change the name and press Save: the write never answers here, so the busy state stays to be looked at. */
export const Busy: Story = { args: { name: "Big Dawgs", motto: "" } };
/** Email and code looks of a text, a password typed twice, a select, a number and a yes or no, in a dialog that creates. */
export const MoreKinds: Story = { render: () => <MoreFieldKinds />, args: { name: "", motto: "" } };
/** A choice as cards and as segments, ticks with one locked, many emails, a time zone and a locked value. */
export const GroupKinds: Story = { render: () => <GroupFieldKinds />, args: { name: "", motto: "" } };
