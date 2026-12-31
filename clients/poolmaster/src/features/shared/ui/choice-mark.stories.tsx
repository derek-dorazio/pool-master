import type { StoryObj } from "@storybook/react-vite";
import { ChoiceMark } from "./choice-mark";
import { CheckList } from "./check-list";
import { StatusBadge } from "./status-badge";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Navigation/ChoiceMark",
  component: ChoiceMark,
  args: { label: "Has a contest counted by your plan" },
  parameters: {
    inventory: [
      {
        piece: { ChoiceMark },
        kind: "primitive",
        job: "A small tick on a choice, named on hover.",
        useWhen: "A choice in a ChoiceList, ChoiceChips or PageTabs is marked, such as a league already used this year; pass it as the item's `mark`.",
        notWhen: [
          { when: "the mark is a status in words", use: { StatusBadge } },
          { when: "it shows a requirement met or not", use: { CheckList } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ChoiceMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The tick a choice carries, named on hover: Create contest's sports leagues used this year. */
export const Used: Story = {};
