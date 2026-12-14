import type { Meta, StoryObj } from "@storybook/react-vite";
import { LockedChoice } from "./locked-choice";

const meta = {
  title: "Forms/LockedChoice",
  component: LockedChoice,
  args: { children: "Kansas City", chosenLabel: "Picked", isChosen: true },
} satisfies Meta<typeof LockedChoice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The entry's pick once picks lock, marked with a check. */
export const Chosen: Story = {};

/** The other side of a locked game, plain and muted. */
export const NotChosen: Story = { args: { children: "Buffalo", isChosen: false } };
