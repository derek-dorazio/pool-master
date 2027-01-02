import type { StoryObj } from "@storybook/react-vite";
import { TeamLine } from "./team-line";
import { LockedChoice } from "./locked-choice";
import { DataGrid } from "./data-grid";
import { SeedChip } from "./seed-chip";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/TeamLine",
  component: TeamLine,
  args: { name: "Auburn", seed: 1 },
  decorators: [(Story) => <div className="w-44"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { TeamLine },
        kind: "primitive",
        job: "One team on one line of a bracket: its seed, its name, and once its game is decided a tick or a cross, or why it cannot be picked. It saves nothing: a line that can still be picked is what is inside a PickChoice, and a line given a chooser is a button that only opens it.",
        useWhen: "A bracket's game shows each of its two teams.",
        notWhen: [
          { when: "only the seed is shown beside a name", use: { SeedChip } },
          { when: "a locked choice is shown outside a bracket", use: { LockedChoice } },
          { when: "a table's row shows the team it picked, which is a column of the team kind", use: { DataGrid } },
        ],
        builtFrom: [{ SeedChip }],
      },
    ],
  },
} satisfies GalleryMeta<typeof TeamLine>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A game not played yet: plain. */
export const NotPlayed: Story = {};
/** The pick was right. */
export const Right: Story = { args: { mark: "right" } };
/** The pick was wrong: struck through, with who really won in grey. */
export const Wrong: Story = { args: { name: "Michigan", seed: 5, mark: "wrong", actualName: "UC San Diego" } };
/** A later pick whose team is already out. */
export const AlreadyOut: Story = { args: { name: "Texas A&M", seed: 4, mark: "wrong" } };
/** Waiting for an earlier pick to fill it. */
export const Open: Story = { args: { name: "Round of 32 winner", isOpen: true } };
/** A seat a root admin can set: a button that opens the seat's chooser. */
export const SeatToChoose: Story = { args: { opens: () => undefined } };
/** A seat nobody holds yet. */
export const EmptySeat: Story = { args: { name: "Empty seat", isOpen: true, opens: () => undefined } };
/** A long name is cut short on the line and whole on hover. */
export const LongName: Story = { args: { name: "North Carolina Agricultural and Technical", seed: 16 } };
/** The API refuses the team: its reason stands at the line's end, and the name gives way to it. */
export const CannotBePicked: Story = { args: { name: "North Carolina Agricultural and Technical", seed: 16, reason: "Withdrawn" } };
/** The right half of a bracket: seed after the name. */
export const Mirrored: Story = { args: { isMirrored: true, mark: "right" } };
