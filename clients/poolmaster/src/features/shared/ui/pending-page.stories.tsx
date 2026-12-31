import type { StoryObj } from "@storybook/react-vite";
import { PendingPage } from "./pending-page";
import { ErrorState, LoadingState } from "./state";
import { QueryState } from "./read-states";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Feedback/PendingPage",
  component: PendingPage,
  args: { children: <LoadingState body="Loading this member..." /> },
  parameters: {
    inventory: [
      {
        piece: { PendingPage },
        kind: "composite",
        job: "Holds the header's place while a page whose header names the thing being read loads or fails.",
        useWhen: "The page's header shows the team, contest or league being read.",
        notWhen: [
          { when: "the header is fixed text: draw it and put the read's state in the body", use: { QueryState } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof PendingPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {};
export const LoadingWithTabs: Story = { args: { hasTabs: true, children: <LoadingState body="Loading contest..." /> } };
export const Failed: Story = {
  args: { children: <ErrorState body="We couldn't load this contest." onRetry={() => undefined} /> },
};
