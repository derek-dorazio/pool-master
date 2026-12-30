import type { Meta, StoryObj } from "@storybook/react-vite";
import type { SavedInPlace } from "@/lib/api-writes";
import { SavedLine } from "./saved-line";

// A page gets this value from `useWrite` and nowhere else; the gallery has no write to run.
const after = (isShown: boolean) => ({ isShown, startedAt: 1 }) as SavedInPlace;

const meta = {
  title: "Feedback/SavedLine",
  component: SavedLine,
  args: { savedInPlace: after(true) },
} satisfies Meta<typeof SavedLine>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AfterASavedPress: Story = {};
export const BeforeAnyPress: Story = { args: { savedInPlace: after(false) } };
