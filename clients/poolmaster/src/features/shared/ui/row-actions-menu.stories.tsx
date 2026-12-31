import type { StoryObj } from "@storybook/react-vite";
import { RowActionsMenu } from "./row-actions-menu";
import { Button } from "./action-button";
import { DropdownMenu } from "./dropdown-menu";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Navigation/RowActionsMenu",
  component: RowActionsMenu,
  args: {
    actions: [
      { label: "Open to league", onSelect: () => undefined },
      { label: "Delete", onSelect: () => undefined, tone: "danger" },
    ],
    label: "Actions for Masters Pool",
  },
  parameters: {
    inventory: [
      {
        piece: { RowActionsMenu },
        kind: "composite",
        job: "A row's quick actions behind \"⋯\": things done or opened from the list without leaving it. It only tells the page which action was chosen: it does not ask first or save by itself yet, so an action that removes or ends something must still be given its question by the page until a menu row takes its write.",
        useWhen: "A row in a grid or list has actions of its own.",
        notWhen: [
          { when: "the menu is not about a row", use: { DropdownMenu } },
          { when: "it is the page's one main action", use: { Button } },
        ],
        builtFrom: [{ DropdownMenu }],
      },
    ],
  },
} satisfies GalleryMeta<typeof RowActionsMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The "⋯" at a list row's end, holding the row's quick actions. */
export const Default: Story = {};
