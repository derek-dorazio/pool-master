import type { StoryObj } from "@storybook/react-vite";
import type { SavedInPlace } from "@/lib/api-writes";
import { SavedLine } from "./saved-line";
import { Switch } from "./switch";
import { Toaster } from "./toaster";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// A page gets this value from `useWrite` and nowhere else; the gallery has no write to run.
const after = (isShown: boolean) => ({ isShown }) as SavedInPlace;

const meta = {
  title: "Feedback/SavedLine",
  component: SavedLine,
  args: { savedInPlace: after(true) },
  parameters: {
    inventory: [
      {
        piece: { SavedLine },
        kind: "primitive",
        job: "The quiet \"Saved\" beside choices that save on a press, such as a game pick.",
        useWhen: "The write saves on a press; put it in the section's `trailing` slot.",
        notWhen: [
          { when: "the control is a switch, which shows its own", use: { Switch } },
          { when: "the write is any other kind, confirmed by its toast", use: { Toaster } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SavedLine>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AfterASavedPress: Story = {};
export const BeforeAnyPress: Story = { args: { savedInPlace: after(false) } };
