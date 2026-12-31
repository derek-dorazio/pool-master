import type { StoryObj } from "@storybook/react-vite";
import { LinkButton } from "./button";
import { PublicInviteJoinPage } from "./page-templates";
import { Text } from "./text";
import { StatusPage } from "./status-page";
import { StickyActionBar } from "./sticky-action-bar";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Page templates/PublicInviteJoinPage",
  component: PublicInviteJoinPage,
  parameters: {
    inventory: [
      {
        piece: { PublicInviteJoinPage },
        kind: "composite",
        job: "The frame of a public invitation or join page, with its one action kept in reach on a phone and its refusal shown above it.",
        useWhen: "Someone arrives from an invite link and is asked to join.",
        notWhen: [
          { when: "the page is only a status, such as an expired link", use: { StatusPage } },
        ],
        builtFrom: [{ StickyActionBar }],
      },
    ],
  },
} satisfies GalleryMeta<typeof PublicInviteJoinPage>;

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
