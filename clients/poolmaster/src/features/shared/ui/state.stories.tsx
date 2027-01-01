import type { StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { EmptyState, ErrorState, InlineError, LoadingState } from "./state";
import { QueryState } from "./read-states";
import { SectionCard } from "./section-card";
import { StatusPage } from "./status-page";
import { Tile } from "./tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Feedback/States",
  component: LoadingState,
  parameters: {
    inventory: [
      {
        piece: { LoadingState },
        kind: "primitive",
        job: "The drawn loading, empty and failed states, one look everywhere (LoadingState, EmptyState, ErrorState), and InlineError for a one-line failure beside what failed.",
        useWhen: "Inside a shared piece that draws a read's states, or a state drawn by hand where no read is behind it.",
        notWhen: [
          { when: "a section waits on its read: give the card `reads`", use: { SectionCard } },
          { when: "one query is read outside a section, such as in a dialog or a peek", use: { QueryState } },
          { when: "the whole page is only a status", use: { StatusPage } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof LoadingState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {};
export const LoadingInline: Story = { args: { size: "inline" } };
/** A list loads with faint placeholder rows under the spinner line. */
export const LoadingList: Story = { args: { body: "Loading members...", rows: 3 } };

export const Empty: StoryObj = {
  render: () => <EmptyState action={<Button size="sm">Create contest</Button>} body="Create one to get the league playing." title="No contests yet" />,
};

export const Error: StoryObj = {
  render: () => <ErrorState body="We couldn't load the leaderboard." onRetry={() => undefined} />,
};

export const InlineErrorLine: StoryObj = {
  render: () => <InlineError>That name is already taken.</InlineError>,
};

/** A failure reading again cannot fix (no access, not found) draws no Try again. */
export const ErrorPermanent: StoryObj = {
  render: () => <ErrorState body="Only members of this league can see it." onRetry={null} title="You do not have access to this league." />,
};

/** In a navy panel, such as a live contest's hero: the panel says what it is, and the lines take their navy colours. */
export const OnNavy: StoryObj = {
  render: () => (
    <Tile padding="none" variant="inverseDeep">
      <LoadingState body="Loading standings..." rows={3} size="inline" />
      <EmptyState body="No submitted entries yet." size="inline" />
      <ErrorState body="We couldn't load the standings." onRetry={() => undefined} size="inline" />
    </Tile>
  ),
};

/** Try again was pressed and the read is running: the button is busy. */
export const ErrorTryingAgain: StoryObj = {
  render: () => <ErrorState isRetrying onRetry={() => undefined} />,
};
