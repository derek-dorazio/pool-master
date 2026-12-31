import type { StoryObj } from "@storybook/react-vite";
import { SeedChip } from "./seed-chip";
import { StatusBadge } from "./status-badge";
import { TeamLine } from "./team-line";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/SeedChip",
  component: SeedChip,
  args: { seed: 1 },
  parameters: {
    inventory: [
      {
        piece: { SeedChip },
        kind: "primitive",
        job: "A team's seed in a knockout: the number in a small navy square beside its name.",
        useWhen: "A seed beside a team on a bracket, a champion card or a leaderboard's champion column.",
        notWhen: [
          { when: "it is a status or any other pill", use: { StatusBadge } },
          { when: "it is a whole bracket line", use: { TeamLine } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SeedChip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A one-digit seed, the square's narrowest. */
export const OneDigit: Story = {};
/** A two-digit seed widens the square rather than shrinking the digits. */
export const TwoDigits: Story = { args: { seed: 16 } };
