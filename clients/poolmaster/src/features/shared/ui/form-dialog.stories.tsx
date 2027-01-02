import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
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
        job: "The one form, in a dialog. It checks from the API's request schema, saves, says a refusal at its top, keeps Save off until something changes, and asks before discarding changes. Its values are the page's unless it is given `reads`: opened while the page around it is reading again, it waits with the loading line and starts from the latest answer, never from one left from before a save.",
        useWhen: "A quick edit of up to three simple fields, opened from an Edit button or a list, where leaving the page would lose the reader's place. `creates` makes it a form for a new thing. Give it `reads` when its choices are not on the page because most visits never open it, or when its save is checked against the version it read (a settings group): it reads them as it opens and keeps that answer until it closes. Those are the two uses: a dialog whose values are already on the page, with no version check, gives no `reads` and follows the page. A write that asks first is asked here.",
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

type Weeks = { id: string; label: string; isCurrent: boolean }[];
const zMoveContest = z.object({ weekId: z.string().min(1) });

/** The dialog with `reads`: its choices are read when it opens, by a read that stands in for a generated one. */
function ChangeWeek({ name, send }: { name: string; send: () => Promise<Weeks> }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Button onClick={() => setOpen(true)} variant="secondary">Change week</Button>
      <FormDialog
        failed="We couldn't load the weeks."
        fields={(field, weeks) => [field.select("weekId", { label: "Starts with", options: weeks.map(({ id, label }) => ({ value: id, label })) })]}
        loading="Loading the weeks..."
        onClose={() => setOpen(false)}
        open={open}
        reads={queryOptions({ queryKey: ["story", "form-dialog", name], queryFn: send, retry: false })}
        request={(values) => ({ path: { id: "contest-1" }, body: values })}
        schema={zMoveContest}
        testId="change-week"
        title="Change week"
        values={(weeks) => ({ weekId: weeks.find(({ isCurrent }) => isCurrent)?.id ?? "" })}
        write={saves}
      />
    </>
  );
}

const WEEKS: Weeks = [{ id: "1", label: "Week 1", isCurrent: false }, { id: "2", label: "Week 2", isCurrent: true }];

/** With `reads`, once the read has answered: the form starts from the answer, with the keyboard on its first field. */
export const ReadAsItOpens: StoryObj = { render: () => <ChangeWeek name="answers" send={() => Promise.resolve(WEEKS)} /> };
/** With `reads`, before the answer: the loading line stands in the fields' place, Save is off, and Cancel leaves without a question. */
export const WaitingForItsRead: StoryObj = { render: () => <ChangeWeek name="waits" send={() => new Promise(() => undefined)} /> };
/** With `reads`, when the read went wrong: the failed line with Try again stands in the fields' place. */
export const ReadFailed: StoryObj = { render: () => <ChangeWeek name="fails" send={() => Promise.reject(new Error("offline"))} /> };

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
