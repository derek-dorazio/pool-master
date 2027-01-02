import type { StoryObj } from "@storybook/react-vite";
import { codePatternOf } from "@poolmaster/contract";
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
  inviteCode: z.string().regex(codePatternOf("LEAGUE_ADDRESS")).optional(),
  password: z.string().min(8),
  timeFormat: z.enum(["H12", "H24"]),
  colorScheme: z.enum(["LIGHT", "DARK"]).optional(),
  entriesPerMember: z.number().int().min(1).max(5),
  allowsLateEntries: z.boolean(),
});
const TIME_FORMATS = [{ value: "H12", label: "12-hour" }, { value: "H24", label: "24-hour" }] as const;
const COLOR_SCHEMES = [{ value: "LIGHT", label: "Light" }, { value: "DARK", label: "Dark" }] as const;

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
        field.text("inviteCode", { label: "Invite code", as: "code", codeKind: "LEAGUE_ADDRESS", helperText: "From your commissioner's invite." }),
        field.password("password", { label: "Password", autoComplete: "new-password", confirm: { label: "Confirm password" } }),
        field.select("timeFormat", { label: "Time format", options: TIME_FORMATS }),
        field.select("colorScheme", { label: "Colour scheme", options: COLOR_SCHEMES, noChoice: "Match my device" }),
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
      values={{ email: "", inviteCode: "", password: "", timeFormat: "H12", colorScheme: "", entriesPerMember: 1, allowsLateEntries: false }}
      write={gallerySaves}
    />
  );
}

const zPlanPriceRequest = z.object({ yearlyCents: z.int().gte(500).lte(50_000), setUpCents: z.int().gte(0).lte(50_000).optional() });

/** Amounts of money. Type "$1,250.5" or "12.345" and press Save, or leave the box on "12.5". */
function MoneyKind() {
  return (
    <FormDialog
      creates="Add plan"
      fields={(field) => [
        field.money("yearlyCents", { label: "Yearly price", helperText: "From $5.00 to $500.00." }),
        field.money("setUpCents", { label: "Set-up price" }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "plan-1" }, body: values })}
      schema={zPlanPriceRequest}
      testId="money"
      title="Plan price"
      values={{ yearlyCents: 2500, setUpCents: "" }}
      write={gallerySaves}
    />
  );
}

const zPointsRequest = z.union([
  z.object({ source: z.enum(["PROFILE"]), pointsProfileId: z.uuid() }),
  z.object({ source: z.enum(["CUSTOM"]), customPoints: z.array(z.int().gte(0).lte(1000)).min(1).max(50) }),
]);
const STANDARD_PROFILE_ID = "00000000-0000-4000-8000-000000000001";
const STEEP_PROFILE_ID = "00000000-0000-4000-8000-000000000002";

/** A request of two cases: one list picks a profile, or the custom points that are then typed. */
function RequestCases() {
  return (
    <FormDialog
      fields={(field) => [
        field.choice("source", {
          label: "Points",
          look: "cards",
          options: [
            { value: "PROFILE", sets: { field: "pointsProfileId", value: STANDARD_PROFILE_ID }, label: "Standard", description: "10, 8, 6, 5, 4, 3, 2, 1" },
            { value: "PROFILE", sets: { field: "pointsProfileId", value: STEEP_PROFILE_ID }, label: "Steep", description: "25, 15, 10, 5" },
            { value: "CUSTOM", label: "Custom", description: "Your own points for each place." },
          ],
        }),
        field.numbers("customPoints", { label: "Custom points" }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "league-1" }, body: values })}
      schema={zPointsRequest}
      testId="cases"
      title="Championship points"
      values={{ source: "PROFILE", pointsProfileId: STANDARD_PROFILE_ID, customPoints: [] }}
      write={gallerySaves}
    />
  );
}

const zWindowRequest = z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime(), publishedAt: z.iso.datetime().optional() });

/** Dates and times in a zone the API gave: two in a row side by side, one on its own, which may be left blank. */
function DateTimeKind() {
  return (
    <FormDialog
      fields={(field) => [
        field.dateTime("startsAt", { label: "From", timeZone: "America/New_York" }),
        field.dateTime("endsAt", { label: "To", timeZone: "America/New_York", help: "The window ends just before this moment." }),
        field.number("games", { label: "Games" }),
        field.dateTime("publishedAt", { label: "Published", timeZone: "Europe/Berlin" }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "slot-1" }, body: values })}
      schema={zWindowRequest.extend({ games: z.int() })}
      testId="date-time"
      title="Change window"
      values={{ startsAt: "2027-12-18T10:00:00.000Z", endsAt: "2027-12-21T12:00:00.000Z", games: 4, publishedAt: "" }}
      write={gallerySaves}
    />
  );
}

/**
 * The field kinds the form has, each made by the builder a frame hands to `fields`: `text` (with
 * its `email` and `code` looks), `longText`, `icon`, `password`, `select`, `number`, `money`, `yesNo`, `choice`, `checks`, `emails`,
 * `timeZone` and `dateTime`. Any field but an icon can be `locked` with the API's reason. A field that the API's schema leaves optional says "(optional)"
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
/** `money`: dollars in the box behind a fixed "$", cents in the form and in what it sends. */
export const Money: Story = { render: () => <MoneyKind />, args: { name: "", motto: "" } };
/** Choose Custom: its points appear with no "(optional)". Press Save with the box empty: they are required. Choose Standard again and Save is off. */
export const Cases: Story = { render: () => <RequestCases />, args: { name: "", motto: "" } };
/** `dateTime`: the wall clock in the zone beside the box, the instant in the form and in what it sends. */
export const DateTime: Story = { render: () => <DateTimeKind />, args: { name: "", motto: "" } };
