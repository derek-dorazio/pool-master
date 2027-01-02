import type { StoryObj } from "@storybook/react-vite";
import { StageTrack } from "./stage-track";
import { Tile } from "./tile";
import { NumberedSteps } from "./numbered-steps";
import { ProgressIndicator } from "./progress";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/StageTrack",
  component: StageTrack,
  args: { currentIndex: 1, stages: ["Set up", "Open", "Live", "Final"], testId: "story-stage-track" },
  parameters: {
    inventory: [
      {
        piece: { StageTrack },
        kind: "primitive",
        job: "A fixed run of stages with the current one marked.",
        useWhen: "Where a contest or other thing stands in its lifecycle.",
        notWhen: [
          { when: "they are steps for the reader to follow", use: { NumberedSteps } },
          { when: "it is a value against a limit", use: { ProgressIndicator } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof StageTrack>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OnACard: Story = {
  render: (args) => (
    <Tile padding="md">
      <StageTrack {...args} />
    </Tile>
  ),
};

export const OnANavyPanel: Story = {
  args: { currentIndex: 2, surface: "inverse" },
  render: (args) => (
    <Tile padding="md" variant="inverse">
      <StageTrack {...args} />
    </Tile>
  ),
};

export const Final: Story = { args: { currentIndex: 3 } };
