import type { StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Toaster } from "./toaster";
import { showToast } from "@/lib/toast-store";
import { Notice } from "./notice";
import { SavedLine } from "./saved-line";
import { Switch } from "./switch";
import { Toast } from "./toast";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Feedback/Toaster",
  component: Toaster,
  decorators: [
    (Story) => (
      <>
        <Button onClick={() => showToast({ title: "Profile saved", tone: "success" })} type="button">
          Save
        </Button>
        <Story />
      </>
    ),
  ],
  parameters: {
    inventory: [
      {
        piece: { Toaster },
        kind: "composite",
        job: "The app's one place for toasts, mounted at the root, so a toast outlives the dialog it closed or the page it left.",
        useWhen: "A save went through: the write's `saved` shows here. `showToast` is for an outcome that is not a write, such as a copied link.",
        notWhen: [
          { when: "the user must fix something before submitting", use: { Notice } },
          { when: "a choice saved on a press", use: { SavedLine } },
          { when: "a switch saved", use: { Switch } },
        ],
        builtFrom: [{ Toast }],
      },
    ],
  },
} satisfies GalleryMeta<typeof Toaster>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The app's one place for toasts: a save closes its dialog and confirms here. */
export const Default: Story = {};
