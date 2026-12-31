import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { EmptyState, ErrorState, InlineError, LoadingState } from "./state";

const meta = {
  title: "Feedback/States",
  component: LoadingState,
} satisfies Meta<typeof LoadingState>;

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

/** Try again was pressed and the read is running: the button is busy. */
export const ErrorTryingAgain: StoryObj = {
  render: () => <ErrorState isRetrying onRetry={() => undefined} />,
};
