import type { StoryObj } from "@storybook/react-vite";
import { Chip, StatusBadge } from "./status-badge";
import { ChoiceChips } from "./choice-chips";
import { Notice } from "./notice";
import { SeedChip } from "./seed-chip";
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
        job: "A small pill for a status.",
        useWhen: "A status beside the thing it describes.",
        notWhen: [
          { when: "it is a sentence-case pill that is not a status", use: { Chip } },
          { when: "the reader must act on it", use: { Notice } },
        ],
      },
      {
        piece: { Chip },
        kind: "primitive",
        job: "A sentence-case pill: gold, something open or on offer, or something not here yet.",
        useWhen: "A short label on a card or row that is not a status.",
        notWhen: [
          { when: "it is a status", use: { StatusBadge } },
          { when: "the pills are choices kept in the link", use: { ChoiceChips } },
          { when: "it is a knockout seed", use: { SeedChip } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof StatusBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Tones: Story = {
  render: () => (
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
  ),
};

/** Sentence-case pills: the gold brand pill, its tint and a not-yet placeholder. */
export const Chips: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <Chip tone="brand">Champion</Chip>
      <Chip tone="brandTint">3 entries</Chip>
      <Chip tone="placeholder">Not picked</Chip>
    </div>
  ),
};
