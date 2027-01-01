import type { StoryObj } from "@storybook/react-vite";
import { Chip, StatusBadge } from "./status-badge";
import { EnumBadge } from "./enum-badge";
import { OnOffBadge } from "./on-off-badge";
import { FilterPicker } from "./filter-picker";
import { Notice } from "./notice";
import { SeedChip } from "./seed-chip";
import { Tile } from "./tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/StatusBadge",
  component: StatusBadge,
  args: { children: "Live" },
  parameters: {
    inventory: [
      {
        piece: { StatusBadge },
        kind: "primitive",
        job: "A small-caps pill for words that are not an enum's, and the outlined uppercase tagline pill.",
        useWhen: "A short marker in small caps that the API does not send as an enum status.",
        notWhen: [
          { when: "it is an enum status from the API", use: { EnumBadge } },
          { when: "it is a sentence-case pill", use: { Chip } },
          { when: "the reader must act on it", use: { Notice } },
        ],
      },
      {
        piece: { Chip },
        kind: "primitive",
        job: "A sentence-case pill: gold, something open or on offer, or something not here yet.",
        useWhen: "A short label on a card or row whose words are free text or a name, such as a plan or \"New\".",
        notWhen: [
          { when: "it is an enum status from the API", use: { EnumBadge } },
          { when: "it is a yes or no", use: { OnOffBadge } },
          { when: "the pills are choices kept in the link", use: { FilterPicker } },
          { when: "it is a knockout seed", use: { SeedChip } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof StatusBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

const everyTone = (
  <div className="flex flex-wrap gap-2">
    <StatusBadge tone="neutral">Draft</StatusBadge>
    <StatusBadge tone="info">Open</StatusBadge>
    <StatusBadge tone="active">Active</StatusBadge>
    <StatusBadge tone="live">Live</StatusBadge>
    <StatusBadge tone="locked">Locked</StatusBadge>
    <StatusBadge tone="final">Final</StatusBadge>
    <StatusBadge tone="completed">Completed</StatusBadge>
    <StatusBadge tone="success">Paid</StatusBadge>
    <StatusBadge tone="warning">Needs picks</StatusBadge>
    <StatusBadge tone="danger">Cancelled</StatusBadge>
    <StatusBadge tone="failed">Failed</StatusBadge>
    <StatusBadge tone="inactive">Inactive</StatusBadge>
    <StatusBadge tone="brandOutline">Game day</StatusBadge>
  </div>
);

const everyChip = (
  <div className="flex flex-wrap gap-2">
    <Chip tone="brand">Champion</Chip>
    <Chip tone="brandTint">3 entries</Chip>
    <Chip tone="placeholder">Not picked</Chip>
  </div>
);

export const Tones: Story = { render: () => everyTone };

/** Sentence-case pills: the gold brand pill, its tint and a not-yet placeholder. */
export const Chips: Story = { render: () => everyChip };

/** On a navy panel and the deeper navy inside one: the panel says what it is, and each tone keeps its meaning. */
export const OnNavy: Story = {
  render: () => (
    <div className="space-y-4">
      <Tile variant="inverse">{everyTone}{everyChip}</Tile>
      <Tile variant="inverseDeep">{everyTone}{everyChip}</Tile>
    </div>
  ),
};
