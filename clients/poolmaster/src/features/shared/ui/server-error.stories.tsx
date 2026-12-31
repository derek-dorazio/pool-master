import type { StoryObj } from "@storybook/react-vite";
import { ServerErrorBar } from "./server-error";
import { FormDialog } from "./form-dialog";
import { Notice } from "./notice";
import { QueryState } from "./read-states";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Feedback/ServerErrorBar",
  component: ServerErrorBar,
  args: { error: new Error("The server did not answer."), onRetry: () => undefined },
  parameters: {
    inventory: [
      {
        piece: { ServerErrorBar },
        kind: "primitive",
        job: "A failure bar with an optional Retry, for an older form's blocking server error.",
        useWhen: "An older shared form that has not moved to the one form yet. No new screen starts here.",
        notWhen: [
          { when: "a dialog form is refused, which says so at its own top", use: { FormDialog } },
          { when: "a read failed", use: { QueryState } },
          { when: "the reader must know something else now", use: { Notice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ServerErrorBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithRetry: Story = {};
export const Titled: Story = { args: { title: "We couldn't load members" } };
