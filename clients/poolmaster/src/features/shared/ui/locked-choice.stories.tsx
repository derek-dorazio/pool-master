import type { StoryObj } from "@storybook/react-vite";
import { LockedChoice } from "./locked-choice";
import { PickChoice } from "./pick-choice";
import { LockedSection } from "./locked-section";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/LockedChoice",
  component: LockedChoice,
  args: { children: "Kansas City", chosenLabel: "Picked", isChosen: true },
  parameters: {
    inventory: [
      {
        piece: { LockedChoice },
        kind: "primitive",
        job: "A choice that can no longer be changed, such as a pick'em side once picks lock: the line of a small choice button, not a button, with a check on the chosen one.",
        useWhen: "A choice is shown after it locked.",
        notWhen: [
          { when: "the choice can still be made", use: { PickChoice } },
          { when: "the plan leaves a whole section out", use: { LockedSection } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof LockedChoice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The entry's pick once picks lock, marked with a check. */
export const Chosen: Story = {};

/** The other side of a locked game, plain and muted. */
export const NotChosen: Story = { args: { children: "Buffalo", isChosen: false } };
