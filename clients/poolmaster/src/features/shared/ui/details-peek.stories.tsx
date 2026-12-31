import type { StoryObj } from "@storybook/react-vite";
import { DetailsPeek, PeekCard } from "./details-peek";
import { LoadingState } from "./state";
import { Text } from "./text";
import { ExpandableRow } from "./expandable-row";
import { HelpTip } from "./help-tip";
import { ReadOnlyDetailModal } from "./modal-templates";
import { Notice } from "./notice";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "More info/DetailsPeek",
  component: DetailsPeek,
  args: {
    label: "About Weekend Warriors 2",
    testId: "story-peek",
    children: (
      <PeekCard
        facts={[
          { label: "Team", value: "Weekend Warriors" },
          { label: "Owners", value: "Sam Rivera, Alex Chen" },
        ]}
        link={{ label: "Team page", testId: "story-peek-link", to: "/team" }}
        subtitle="Entry 2 of 3"
        title="Weekend Warriors 2"
      />
    ),
  },
  decorators: [(Story) => <span className="inline-flex items-center gap-2"><Text variant="strong">Weekend Warriors 2</Text><Story /></span>],
  parameters: {
    inventory: [
      {
        piece: { DetailsPeek },
        kind: "primitive",
        job: "An (i) after the name of one thing that opens a peek of its facts (a PeekCard). A value or a board cell can be the way in instead.",
        useWhen: "Facts about one entry, event, player or team in a list, behind a click or hover that makes its own read.",
        notWhen: [
          { when: "it explains how something works", use: { HelpTip } },
          { when: "it is a row's breakdown that stays open to compare", use: { ExpandableRow } },
          { when: "the reader must know it now", use: { Notice } },
          { when: "it is a look-only dialog of a whole record", use: { ReadOnlyDetailModal } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof DetailsPeek>;

export default meta;
type Story = StoryObj<typeof meta>;

/** (i) About a thing: an entry, event or team. Hover on a desktop, tap on a phone. */
export const Entry: Story = {};
export const Loading: Story = { args: { children: <LoadingState body="Loading team..." size="inline" /> } };

/** A value that opens (#1747): a team's wins on a leaderboard, the games it played in the card. */
export const OnAValue: Story = {
  args: {
    children: (
      <PeekCard
        facts={[
          { label: "First Round", value: "beat Miami 4-1" },
          { label: "Conference Semifinals", value: "beat Indiana 4-2" },
        ]}
        title="Boston Celtics"
      />
    ),
    icon: "2",
    label: "Wins for Boston Celtics",
    trigger: "text",
  },
};

/** A board cell that opens (#1758): a squares box's initials, its holder's full name in the card. */
export const OnACell: Story = {
  args: {
    children: <PeekCard facts={[{ label: "Numbers", value: "Chiefs 7 · Eagles 3" }, { label: "Won", value: "Q1" }]} title="Big Hitters" />,
    className: "flex size-8 rounded-sm border border-border bg-card text-xs font-semibold",
    icon: <span className="flex size-full items-center justify-center">BH</span>,
    label: "Row 1, column 1: Big Hitters",
    trigger: "cell",
  },
};
