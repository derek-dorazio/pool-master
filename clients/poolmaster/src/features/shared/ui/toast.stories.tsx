import type { StoryObj } from "@storybook/react-vite";
import { Toast, ToastProvider, ToastViewport } from "./toast";
import { Toaster } from "./toaster";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Feedback/Toast",
  component: Toast,
  args: { open: true, title: "Picks saved", description: "You can change them until 7:00 AM ET." },
  decorators: [(Story) => <ToastProvider><Story /><ToastViewport /></ToastProvider>],
  parameters: {
    inventory: [
      {
        piece: { Toast },
        kind: "primitive",
        job: "The drawn toast and its parts (ToastProvider, ToastViewport). The Toaster's own part.",
        useWhen: "Never from a page: the app's one Toaster draws every toast.",
        notWhen: [
          { when: "a write went through: its definition's `saved` answers the toast", use: { Toaster } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Toast>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A save closes its dialog and says so here: no green success boxes on the page. */
export const Success: Story = { args: { tone: "success" } };
export const Default: Story = {};
export const Danger: Story = { args: { tone: "danger", title: "We couldn't save your picks", description: undefined } };
