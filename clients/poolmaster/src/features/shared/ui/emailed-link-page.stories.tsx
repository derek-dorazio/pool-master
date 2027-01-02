import type { StoryObj } from "@storybook/react-vite";
import { LinkButton } from "./button";
import { EmailedLinkPage } from "./emailed-link-page";
import { Page } from "./page";
import { StatusPage } from "./status-page";
import { PublicInviteJoinPage } from "./page-templates";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Page templates/EmailedLinkPage",
  component: EmailedLinkPage,
  args: {
    token: "a-token",
    deadLink: {
      kind: "expired",
      title: "This link has expired",
      body: "Reset links work once, for a short time.",
      action: <LinkButton to="/">Send a new link</LinkButton>,
    },
    children: () => <StatusPage body="Everyone is signed out." kind="confirm" title="Put your email address back" />,
  },
  parameters: {
    inventory: [
      {
        piece: { EmailedLinkPage },
        kind: "composite",
        job: "The frame of a page opened from an emailed link: it draws the dead-link page when there is no token, or once a write inside it is refused as a dead link.",
        useWhen: "Someone arrives from an emailed link that can die, such as a password reset or an unsubscribe.",
        notWhen: [
          { when: "the page is reached by an ordinary link", use: { Page } },
          { when: "the link is an invitation, which has its own join page", use: { PublicInviteJoinPage } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof EmailedLinkPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LiveLink: Story = {};
export const NoToken: Story = { args: { token: null } };
