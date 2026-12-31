import type { StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Notice } from "./notice";
import { HelpTip } from "./help-tip";
import { QueryState } from "./read-states";
import { StatusPage } from "./status-page";
import { Toaster } from "./toaster";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "More info/Notice",
  component: Notice,
  args: { title: "Picks close at 7:00 AM ET", children: "Make your picks before the first tee time." },
  parameters: {
    inventory: [
      {
        piece: { Notice },
        kind: "primitive",
        job: "One sentence the reader must know now, always visible right above what it affects, with at most one action.",
        useWhen: "A deadline, a draft, a lock, an error or a plan limit.",
        notWhen: [
          { when: "the page is explaining itself", use: { HelpTip } },
          { when: "a save went through", use: { Toaster } },
          { when: "a read is loading, failed or empty", use: { QueryState } },
          { when: "the whole page is the message", use: { StatusPage } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Notice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The Notice (!) pattern: what the reader must know now, always visible. */
export const Info: Story = {};
export const Warning: Story = { args: { tone: "warning" } };
export const Danger: Story = { args: { tone: "danger", title: "We couldn't save your picks" } };
/** Being retired (#1599): a save closes its dialog and shows a toast instead. */
export const Success: Story = { args: { tone: "success", title: "Saved" } };
export const WithAction: Story = { args: { action: <Button size="sm" variant="secondary">Make picks</Button> } };
