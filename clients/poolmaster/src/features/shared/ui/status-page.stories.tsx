import type { StoryObj } from "@storybook/react-vite";
import { Button, LinkButton } from "./button";
import { Notice } from "./notice";
import { StatusPage } from "./status-page";
import { QueryState } from "./read-states";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Page templates/StatusPage",
  component: StatusPage,
  args: {
    kind: "notFound",
    title: "Page not found",
    body: "The link may be old or mistyped.",
    action: <LinkButton to="/">Go to my leagues</LinkButton>,
  },
  parameters: {
    inventory: [
      {
        piece: { StatusPage },
        kind: "composite",
        job: "A page that is only a status: a symbol, a title, one plain line and one action.",
        useWhen: "Not found, a crash, a dead or expired link, or the done or confirm step after a link from an email.",
        notWhen: [
          { when: "the page has content that failed to load", use: { QueryState } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof StatusPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NotFound: Story = {};
export const Crash: Story = {
  args: { kind: "error", title: "Something went wrong", body: "Reload to try again.", action: <Button>Reload</Button> },
};
export const Expired: Story = {
  args: { kind: "expired", title: "This link has expired", body: "Reset links work once, for a short time.", action: <LinkButton to="/">Send a new link</LinkButton> },
};
export const Done: Story = {
  args: { kind: "done", title: "Check your email", body: "If an account matches, a reset link is on its way.", action: <LinkButton to="/" variant="secondary">Back to sign in</LinkButton> },
};
export const ConfirmWithError: Story = {
  args: {
    kind: "confirm",
    title: "Put your email address back",
    body: "Everyone is signed out and you'll set a new password.",
    children: <Notice tone="danger">Another account uses that email address now.</Notice>,
    action: <Button>Put my address back</Button>,
  },
};
