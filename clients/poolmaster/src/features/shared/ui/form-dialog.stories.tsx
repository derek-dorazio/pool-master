import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { z } from "zod";
import { GALLERY_GLYPHS as GLYPHS, GALLERY_ICONS as ICONS, galleryIsRefused as isRefused, gallerySaves as saves } from "@/test/form-gallery-sample";
import { apiWrite } from "@/lib/api-writes";
import { answerAfter } from "@/test/gallery-sends";
import { Button } from "./action-button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { ReadOnlyDetailModal } from "./modal-templates";
import { Switch } from "./switch";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { refusalOf, type StatedRefusal } from "./refusal";

// The gallery has no API: this stands in for a generated request schema, and the writes answer by a timer.
const zUpdateTeamRequest = z.object({
  name: z.string().min(1).max(40),
  motto: z.string().max(80).optional(),
  iconKey: z.enum(["STAR", "FLAG", "BOLT"]),
});

function EditTeam({ refusal, write }: { refusal?: StatedRefusal | null; write: typeof saves }) {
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
        refusal={refusal}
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
  title: "Dialogs/FormDialog",
  component: EditTeam,
  parameters: {
    inventory: [
      {
        piece: { FormDialog },
        kind: "composite",
        job: "The one form, in a dialog. It checks from the API's request schema, saves, says a refusal at its top, keeps Save off until something changes, and asks before discarding changes.",
        useWhen: "A quick edit of up to three simple fields, opened from an Edit button or a list, where leaving the page would lose the reader's place. `creates` makes it a form for a new thing. A write that asks first is asked here.",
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
/** The API rules the form out now: the button and every field are held, and the dialog says why above the fields. */
export const RuledOut: Story = { args: { refusal: refusalOf("SquadChangeRefusal", "SQUAD_INACTIVE"), write: saves } };

const asksToSave = apiWrite<{ ok: boolean }, { path: { id: string }; body: z.output<typeof zUpdateTeamRequest> }>(() => ({ mutationFn: answerAfter(1500, () => ({ ok: true })) }), {
  invalidates: () => [],
  asks: { title: ({ body }) => `Rename the team to ${body.name}?`, confirmLabel: "Rename", sentence: () => "Everyone in the league sees the new name." },
  log: { feature: "gallery", action: "gallery.rename" },
});

/** Its write asks: change the name and Save. Once the fields pass, the question opens with what was typed, and confirming saves. */
export const AsksFirst: StoryObj = {
  render: () => (
    <FormDialog
      fields={(field) => [field.text("name", { label: "Team name" })]}
      onClose={() => undefined}
      open
      request={(body) => ({ path: { id: "team-1" }, body })}
      schema={zUpdateTeamRequest}
      testId="rename-team"
      title="Rename team"
      values={{ name: "Big Dawgs", motto: "", iconKey: "STAR" }}
      write={asksToSave}
    />
  ),
};
