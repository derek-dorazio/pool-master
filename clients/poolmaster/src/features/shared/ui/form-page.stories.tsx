import type { Meta, StoryObj } from "@storybook/react-vite";
import { z } from "zod";
import { GALLERY_GLYPHS as GLYPHS, GALLERY_ICONS as ICONS, galleryIsRefused as isRefused, gallerySaves as saves } from "@/test/form-gallery-sample";
import { FormPage } from "./form-page";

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

/**
 * The form as a page. Use it for a form the person came to the page to fill in; a quick edit or
 * create started from a list or a button is a `FormDialog`. The page places Cancel and the one
 * button, checks on the press, shows a refusal at the top and asks before changes are discarded.
 */
const meta = {
  title: "Forms/FormPage",
  component: TeamPage,
} satisfies Meta<typeof TeamPage>;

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
