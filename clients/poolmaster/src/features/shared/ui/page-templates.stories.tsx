import type { Meta, StoryObj } from "@storybook/react-vite";
import { LinkButton } from "./button";
import { PublicInviteJoinPage } from "./page-templates";
import { Text } from "./text";

const meta = {
  title: "Page/PublicInviteJoinPage",
  component: PublicInviteJoinPage,
} satisfies Meta<typeof PublicInviteJoinPage>;

export default meta;

const joinLeague = { disabled: false, isBusy: false, label: "Join league", onClick: () => undefined, testId: "join" };

export const InviteJoin: StoryObj = {
  render: () => (
    <PublicInviteJoinPage
      context={<Text variant="meta">Sam Rivera invited you</Text>}
      primaryAction={joinLeague}
      secondaryAction={<LinkButton to="/" variant="secondary">Not now</LinkButton>}
      title="Join Weekend Warriors"
    >
      <Text>24 members · Golf</Text>
    </PublicInviteJoinPage>
  ),
};

/** On a phone, the primary action stays in a bar at the bottom until its own row scrolls into view. */
export const PhoneBar: StoryObj = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
  render: () => (
    <PublicInviteJoinPage
      primaryAction={joinLeague}
      secondaryAction={<LinkButton to="/" variant="secondary">Not now</LinkButton>}
      title="Join Weekend Warriors"
    >
      <Text>24 members · Golf</Text>
      <div className="h-[150vh]" />
    </PublicInviteJoinPage>
  ),
};
