import type { StoryObj } from "@storybook/react-vite";
import { ExpandableRow } from "./expandable-row";
import { Text } from "./text";
import { DetailsPeek } from "./details-peek";
import { ExpandableTile } from "./expandable-tile";
import { FaqList } from "./faq-list";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "More info/ExpandableRow",
  component: ExpandableRow,
  args: {
    label: "Picks for Weekend Warriors 2",
    summary: <Text variant="strong">Weekend Warriors 2</Text>,
    testId: "story-row",
    children: <div className="px-4 py-3"><Text as="p" variant="meta">Scheffler -8 · McIlroy -5 · Åberg -3</Text></div>,
  },
  parameters: {
    inventory: [
      {
        piece: { ExpandableRow },
        kind: "primitive",
        job: "A row with a chevron that opens in place beneath it on a click and stays open, so several can be compared.",
        useWhen: "A row's breakdown.",
        notWhen: [
          { when: "it is facts about one thing, read and closed", use: { DetailsPeek } },
          { when: "a tile opens across its grid row", use: { ExpandableTile } },
          { when: "the rows are questions and answers", use: { FaqList } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ExpandableRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Show me the breakdown: opens on a click or tap, never on hover. */
export const Row: Story = {};
/** The shaded bar that heads a leaderboard entry, shown open. */
export const Bar: Story = { args: { defaultOpen: true, look: "bar" } };
