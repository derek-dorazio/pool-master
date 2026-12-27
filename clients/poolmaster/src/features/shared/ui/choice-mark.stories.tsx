import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChoiceMark } from "./choice-mark";

const meta = {
  title: "Navigation/ChoiceMark",
  component: ChoiceMark,
  args: { label: "Has a contest this year, counted by your plan" },
} satisfies Meta<typeof ChoiceMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The tick a choice carries, named on hover: Create contest's sports leagues used this year. */
export const Used: Story = {};
