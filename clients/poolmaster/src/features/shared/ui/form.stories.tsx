import type { StoryObj } from "@storybook/react-vite";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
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

/**
 * The field kinds the form has today, each made by the builder a frame hands to `fields`:
 * `text`, `longText` and `icon`. A field that the API's schema leaves optional says "(optional)"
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
