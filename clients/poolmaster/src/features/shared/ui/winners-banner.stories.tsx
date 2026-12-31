import type { StoryObj } from "@storybook/react-vite";
import { WinnersBanner } from "./winners-banner";
import { Notice } from "./notice";
import { TrophyMark } from "./trophy-mark";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/WinnersBanner",
  component: WinnersBanner,
  args: {
    runnersUp: [
      { label: "2nd", metal: "silver", names: ["Lakers 2"], score: "10 pts" },
      { label: "3rd", metal: "bronze", names: ["Sharks 1"], score: "9 pts" },
    ],
    testId: "winners",
    winner: { label: "Winner", metal: "gold", names: ["Big Hitters"], score: "11 pts" },
    yourFinish: "You finished 3rd of 14",
  },
  parameters: {
    inventory: [
      {
        piece: { WinnersBanner },
        kind: "composite",
        job: "A final contest's winners above its standings: the winner and score with the gold trophy, 2nd and 3rd beside it, and the viewer's own finish.",
        useWhen: "A contest is final and its page leads with who won.",
        notWhen: [
          { when: "the news is anything but a final result", use: { Notice } },
          { when: "it marks one place in a row", use: { TrophyMark } },
        ],
        builtFrom: [{ TrophyMark }],
      },
    ],
  },
} satisfies GalleryMeta<typeof WinnersBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
/** The viewer has several entries: every one, best first. */
export const SeveralEntries: Story = { args: { yourFinish: "You finished 3rd, 5th, and 11th of 14" } };
/** A tie for 1st names everyone tied, and leaves no 2nd. */
export const Tie: Story = {
  args: {
    runnersUp: [{ label: "3rd", metal: "bronze", names: ["Sharks 1"], score: "9 pts" }],
    winner: { label: "Tied for 1st", metal: "gold", names: ["Big Hitters", "Lakers 2"], score: "11 pts" },
    yourFinish: "You finished 5th of 14",
  },
};
/** The viewer did not enter. */
export const NotEntered: Story = { args: { yourFinish: null } };
