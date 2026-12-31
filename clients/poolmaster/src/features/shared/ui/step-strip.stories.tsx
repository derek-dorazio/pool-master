import type { StoryObj } from "@storybook/react-vite";
import { StepStrip } from "./step-strip";
import { NumberedSteps } from "./numbered-steps";
import { StageTrack } from "./stage-track";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/StepStrip",
  component: StepStrip,
  args: {
    steps: [
      { title: "Start a league", picture: <div className="aspect-[16/10] w-full bg-muted" /> },
      { title: "Pick a contest", picture: <div className="aspect-[16/10] w-full bg-muted" /> },
      { title: "Follow it live", picture: <div className="aspect-[16/10] w-full bg-muted" /> },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { StepStrip },
        kind: "primitive",
        job: "Steps in order as slim tiles: a title and a picture only.",
        useWhen: "The steps are a reminder beside the page's real subject.",
        notWhen: [
          { when: "the steps are what the page is about", use: { NumberedSteps } },
          { when: "they are stages with the current one marked", use: { StageTrack } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof StepStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three across from the small breakpoint, stacked on a phone. */
export const Default: Story = {};

/** Without pictures: the numeral and title alone. */
export const TitlesOnly: Story = {
  args: { steps: [{ title: "Start a league" }, { title: "Pick a contest" }, { title: "Follow it live" }] },
};
