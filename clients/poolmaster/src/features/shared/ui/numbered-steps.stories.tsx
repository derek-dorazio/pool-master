import type { StoryObj } from "@storybook/react-vite";
import { NumberedSteps } from "./numbered-steps";
import { PlainList } from "./plain-list";
import { StageTrack } from "./stage-track";
import { StepStrip } from "./step-strip";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/NumberedSteps",
  component: NumberedSteps,
  args: {
    steps: [
      { title: "Create a league", body: "Name it and pick a sport." },
      { title: "Invite friends", body: "Share the league's web address." },
      { title: "Start a contest", body: "Members make picks before it starts." },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { NumberedSteps },
        kind: "primitive",
        job: "Steps in order under the gold numeral, as tiles with an optional body and picture.",
        useWhen: "The steps are what the page is about.",
        notWhen: [
          { when: "the steps are only a reminder", use: { StepStrip } },
          { when: "they are plain numbered lines, such as in a dialog", use: { PlainList } },
          { when: "they are stages with the current one marked", use: { StageTrack } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof NumberedSteps>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Titles only, set tighter: three steps beside the sign-in form, or under it on a phone. */
export const CompactTitlesOnly: Story = {
  args: {
    className: "grid-cols-3 gap-3",
    density: "compact",
    steps: [{ title: "Create a league" }, { title: "Invite friends" }, { title: "Start a contest" }],
  },
};
