import type { StoryObj } from "@storybook/react-vite";
import { z } from "zod";
import { GALLERY_GLYPHS as GLYPHS, GALLERY_ICONS as ICONS, galleryIsRefused as isRefused, gallerySaves as saves } from "@/test/form-gallery-sample";
import { Button } from "./action-button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { PageHeader } from "./page-header";
import { PickChoice } from "./pick-choice";
import { StickyActionBar } from "./sticky-action-bar";
import { Switch } from "./switch";
import { Tile } from "./tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// The gallery has no API: this stands in for a generated request schema, and the writes answer by a timer.
const zTeamRequest = z.object({
  name: z.string().min(1).max(40).optional(),
  motto: z.string().max(80).nullish(),
  iconKey: z.enum(["STAR", "FLAG", "BOLT"]),
});
const zEditTeamRequest = zTeamRequest.required({ name: true });

function TeamPage({ creates = false, unavailable, write }: { creates?: boolean; unavailable?: string; write: typeof saves }) {
  return (
    <FormPage
      cancelTo="/"
      creates={creates ? "Create team" : undefined}
      fields={(field) => [
        field.text("name", { label: "Team name", helperText: creates ? "Leave it blank to name your team after you." : undefined }),
        field.longText("motto", { label: "Motto" }),
        field.icon("iconKey", { label: "Team icon", options: ICONS, drawIcon: (key) => <span aria-hidden className="text-2xl">{GLYPHS[key]}</span>, opensWith: "Change team icon" }),
      ]}
      help="The name and icon show beside every entry this team makes."
      request={(values) => ({ path: { id: "team-1" }, body: values })}
      schema={creates ? zTeamRequest : zEditTeamRequest}
      testId="gallery-team"
      title={creates ? "Create your team" : "Edit name and icon"}
      unavailable={unavailable}
      values={{ name: creates ? "" : "Big Dawgs", motto: "", iconKey: "STAR" }}
      write={write}
    />
  );
}

const zEntryRequest = z.object({
  entryName: z.string().min(1).max(20),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
  topPoints: z.number().int().min(1).max(16).optional(),
});
const SCORINGS = [{ value: "STANDARD", label: "Standard" }, { value: "CONFIDENCE", label: "Confidence points" }] as const;

/** The form as one section of a page that has its own header, with a help line and a field that follow what is typed. */
function EntrySection() {
  return (
    <div className="space-y-5">
      <PageHeader title="Week 4 picks" />
      <FormPage
        fields={(field) => [
          field.text("entryName", { label: "Entry name", helperText: (values) => (values.entryName === "" ? undefined : `Shown as "${values.entryName}" on the leaderboard.`) }),
          field.select("scoring", { label: "Scoring", options: SCORINGS }),
          field.number("topPoints", { label: "Top points", shownWhen: { field: "scoring", is: ["CONFIDENCE"] } }),
        ]}
        inSection
        request={(values) => ({ path: { id: "entry-1" }, body: values })}
        schema={zEntryRequest}
        testId="gallery-entry"
        title="Your entry"
        values={{ entryName: "Big Dawgs", scoring: "STANDARD", topPoints: "" }}
        write={saves}
      />
    </div>
  );
}

/**
 * The form as a page. Use it for a form the person came to the page to fill in; a quick edit or
 * create started from a list or a button is a `FormDialog`. The page places Cancel and the one
 * button, checks on the press, shows a refusal at the top and asks before changes are discarded.
 */
const meta = {
  title: "Page templates/FormPage",
  component: TeamPage,
  parameters: {
    inventory: [
      {
        piece: { FormPage },
        kind: "composite",
        job: "The one form, as a page. It checks from the API's request schema, saves, says a refusal at its top, places one Cancel and one Save or Create, keeps Save in reach on a phone, and asks before changes are discarded by Cancel, a link or Back.",
        useWhen: "A form the person came to the page to fill in: creating a thing on its own page, an edit that needs room, or one tab of settings. One per page.",
        notWhen: [
          { when: "it is a quick edit or create started from a list or a button", use: { FormDialog } },
          { when: "it is one setting that applies the moment it is flipped", use: { Switch } },
          { when: "it is a one-way action with nothing to fill in", use: { Button } },
          { when: "it is a pick", use: { PickChoice } },
        ],
        builtFrom: [{ PageHeader }, { Tile }, { StickyActionBar }],
      },
    ],
  },
} satisfies GalleryMeta<typeof TeamPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A form that edits: Save is off until something changes. Change the name and Save: the button spins and every field is held. */
export const Edits: Story = { args: { write: saves } };
/** A form that creates: its button is on from the start and carries the create word. */
export const Creates: Story = { args: { creates: true, write: saves } };
/** Change a field and Save: the reason shows at the top of the form, which keeps what was typed. Typing clears it. */
export const Refused: Story = { args: { write: isRefused } };
/** Empty the name and Save: a text the form's schema requires says so under the field. */
export const CannotBeEmptied: Story = { args: { write: saves } };
/** The form cannot be saved now: the button is off, and the frame says why above the fields. */
export const Unavailable: Story = { args: { creates: true, unavailable: "This league is inactive, so you can't create a team in it.", write: saves } };

/** On a phone: Save stays in a bar at the bottom of the screen while the form's own row is out of view. */
export const OnAPhone: Story = { args: { write: saves }, globals: { viewport: { value: "phone", isRotated: false } } };
/**
 * One section of a page with its own header: no page header, no Cancel unless the section says
 * where it goes. Type in the name and the line under it follows; choose Confidence points and
 * Top points appears.
 */
export const InSection: Story = { render: () => <EntrySection />, args: { write: saves } };
