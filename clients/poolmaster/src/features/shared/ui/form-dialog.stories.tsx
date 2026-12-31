import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { z } from "zod";
import { GALLERY_GLYPHS as GLYPHS, GALLERY_ICONS as ICONS, galleryIsRefused as isRefused, gallerySaves as saves } from "@/test/form-gallery-sample";
import { Button } from "./action-button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { ReadOnlyDetailModal } from "./modal-templates";
import { Switch } from "./switch";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// The gallery has no API: this stands in for a generated request schema, and the writes answer by a timer.
const zUpdateTeamRequest = z.object({
  name: z.string().min(1).max(40),
  motto: z.string().max(80).optional(),
  iconKey: z.enum(["STAR", "FLAG", "BOLT"]),
});

function EditTeam({ write }: { write: typeof saves }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Button onClick={() => setOpen(true)} variant="secondary">Edit team</Button>
      <FormDialog
        fields={(field) => [
          field.text("name", { label: "Team name" }),
          field.longText("motto", { label: "Motto", helperText: "Shown under the team's name." }),
          field.icon("iconKey", { label: "Team icon", options: ICONS, drawIcon: (key) => <span aria-hidden className="text-2xl">{GLYPHS[key]}</span> }),
        ]}
        onClose={() => setOpen(false)}
        open={open}
        request={(values) => ({ path: { id: "team-1" }, body: values })}
        schema={zUpdateTeamRequest}
        size="lg"
        testId="edit-team"
        title="Edit team"
        values={{ name: "Big Dawgs", motto: "", iconKey: "STAR" }}
        write={write}
      />
    </>
  );
}

/**
 * The one form, in its dialog frame. A screen gives the schema, the fields as data, the starting
 * values and the write; the form does the rest. Try: Save is off until something
 * changes; clear the name and Save (the field says why and takes the keyboard); change something
 * and press Cancel, the X or Escape (it asks first).
 */
const meta = {
  title: "Forms/FormDialog",
  component: EditTeam,
  parameters: {
    inventory: [
      {
        piece: { FormDialog },
        kind: "composite",
        job: "The one form, in a dialog. It checks from the API's request schema, saves, says a refusal at its top, keeps Save off until something changes, and asks before discarding changes.",
        useWhen: "A quick edit of up to three simple fields, opened from an Edit button or a list, where leaving the page would lose the reader's place. Editing only for now: it has no create mode until its first create screen is built, so a Create button does not open it.",
        notWhen: [
          { when: "there are more fields, a field that needs room, or sections", use: { FormPage } },
          { when: "it is a one-way action with nothing to fill in", use: { Button } },
          { when: "it only shows a record", use: { ReadOnlyDetailModal } },
          { when: "it is one setting that applies the moment it is flipped", use: { Switch } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof EditTeam>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Change a field and Save: the button spins, every field is held, then the dialog closes and the write confirms. */
export const Saves: Story = { args: { write: saves } };
/** Change a field and Save: the reason shows at the top of the form, which keeps what was typed. Typing clears it. */
export const Refused: Story = { args: { write: isRefused } };
