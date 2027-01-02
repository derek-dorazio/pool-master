import type { StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { actionOf } from "./action-of";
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
        useWhen: "A row's breakdown. Its own actions go in `actions`, beside what opens it. In a list where only some rows open, a row with nothing to open leaves `children` out and is the same bar, unpressable. A list where no row opens is a section's rows, never this.",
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
/** The row's own actions, each pressed without opening it. On a phone the second folds into "⋯". */
export const WithActions: Story = {
  args: { about: "Weekend Warriors 2", look: "bar", actions: [actionOf.edit({ opens: fn() }), actionOf.opens({ label: "Copy link", opens: fn() })] },
};
/** Nothing to open, in a list whose other rows do: the same bar, with no chevron and no press. */
export const NothingToOpen: Story = {
  render: () => <ExpandableRow look="bar" summary={<Text variant="strong">Weekend Warriors 2</Text>} testId="story-row" />,
};
