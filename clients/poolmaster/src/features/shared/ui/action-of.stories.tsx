import type { StoryObj } from "@storybook/react-vite";
import { Button } from "./action-button";
import type { ActionData } from "./action-data";
import { actionOf } from "./action-of";
import { sampleDeletes, sampleReminds, sampleRemoves, sampleRequest } from "@/test/action-gallery-sample";
import { ActionSlot } from "./action-slot";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { refusalOf } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

/** One builder's action, as a row with that action at its end. */
function Built({ rows }: { rows: readonly { name: string; facts: string; action: ActionData }[] }) {
  return (
    <SectionCard title="Each builder, drawn as its standard button">
      <SectionRows>
        {rows.map((row) => <SectionRow actions={[row.action]} facts={row.facts} key={row.name} name={row.name} />)}
      </SectionRows>
    </SectionCard>
  );
}

const meta = {
  title: "Actions/actionOf",
  component: Built,
  args: {
    rows: [
      { name: "actionOf.edit", facts: "Opens the editing of what is shown beside it.", action: actionOf.edit({ label: "Edit rules", to: "/contests/masters-pool/rules" }) },
      { name: "actionOf.create", facts: "Opens the making of a new thing.", action: actionOf.create({ label: "Create contest", to: "/contests/new" }) },
      { name: "actionOf.back", facts: "The way out of a page with nothing to do.", action: actionOf.back({ label: "Back to the league", to: "/league" }) },
      { name: "actionOf.goes", facts: "A page that shows more.", action: actionOf.goes({ label: "View contest", to: "/contests/masters-pool" }) },
      { name: "actionOf.opens", facts: "A dialog or panel the page opens.", action: actionOf.opens({ label: "Scoring details", opens: () => undefined }) },
      { name: "actionOf.runs", facts: "Runs a write on the press, as a Button given the same action.", action: actionOf.runs({ label: "Send reminder", action: { write: sampleReminds, request: sampleRequest } }) },
      { name: "actionOf.remove", facts: "Takes something out while it still exists. Always asks.", action: actionOf.remove({ action: { write: sampleRemoves, request: sampleRequest } }) },
      { name: "actionOf.delete", facts: "Destroys the thing for good. Always asks.", action: actionOf.delete({ action: { write: sampleDeletes, request: sampleRequest } }) },
      { name: "refusal", facts: "Any of them can be held, with the API's reason in words.", action: actionOf.runs({ label: "Send reminder", action: { write: sampleReminds, request: sampleRequest }, refusal: refusalOf("EntryReminderBlock", "ENTRIES_CLOSED", { when: null }) }) },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { actionOf },
        kind: "composite",
        job: "The builders of an action as data: `edit`, `create`, `back`, `goes`, `opens`, `runs`, `remove`, `delete`. Each names the standard button the action is and takes only what it is about: where it goes, or the write a `Button` takes. None takes a look, a size or a handler that writes; `remove` and `delete` take only a write that asks. `label` on `edit`, `remove` and `delete` is for a different noun (\"Edit rules\"), never a different verb. `opens` only opens something the page holds (or copies what the row shows, as Copy link does). `apiAction` names the action wherever the API says whether it may be taken now (Withdraw, Add entry), so the browser spec that matches a screen to the API sees it; plain navigation has none, and nothing in the app reads it.",
        useWhen: "A shared piece has a slot for actions (a section row, a section's title line, a page header, a hero tile, a notice, an empty or status message) or the actions are a row's \"⋯\" menu.",
        notWhen: [
          { when: "the button sits in the page's own layout, outside any piece's slot", use: { Button } },
          { when: "you are a shared piece drawing a slot's actions", use: { ActionSlot } },
        ],
        builtFrom: [{ Button }],
      },
    ],
  },
} satisfies GalleryMeta<typeof Built>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every builder, each drawn by a section row as its standard button. Press Send reminder, Remove and Delete: each runs or asks as its button would. */
export const EachBuilder: Story = {};
