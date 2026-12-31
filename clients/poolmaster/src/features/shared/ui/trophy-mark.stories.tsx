import type { StoryObj } from "@storybook/react-vite";
import { TrophyMark } from "./trophy-mark";
import { Icon } from "./icon";
import { WinnersBanner } from "./winners-banner";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/TrophyMark",
  component: TrophyMark,
  parameters: {
    inventory: [
      {
        piece: { TrophyMark },
        kind: "primitive",
        job: "A drawn trophy: gold while the team it stands for can still win, grey once it is out; silver and bronze for 2nd and 3rd.",
        useWhen: "A champion pick or a final place is marked.",
        notWhen: [
          { when: "it is any other icon", use: { Icon } },
          { when: "it is a final contest's winners", use: { WinnersBanner } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof TrophyMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Gold: the team it stands for can still win. */
export const StillIn: Story = {};
/** Grey: the team is out. */
export const Out: Story = { args: { isOut: true } };
/** Silver: a final contest's 2nd place. */
export const Silver: Story = { args: { metal: "silver" } };
/** Bronze: a final contest's 3rd place. */
export const Bronze: Story = { args: { metal: "bronze" } };
/** `sm` beside words, `md` on its own, `lg` over a winner's name. */
export const Sizes: Story = { render: () => <div className="flex items-center gap-3"><TrophyMark size="sm" /><TrophyMark /><TrophyMark size="lg" /></div> };
