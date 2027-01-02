import type { StoryObj } from "@storybook/react-vite";
import { ProgressIndicator } from "./progress";
import { StageTrack } from "./stage-track";
import { QueryState } from "./read-states";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Feedback/ProgressIndicator",
  component: ProgressIndicator,
  args: { label: "Entries submitted", max: 24, value: 17 },
  parameters: {
    inventory: [
      {
        piece: { ProgressIndicator },
        kind: "primitive",
        job: "A bar for a value against a limit.",
        useWhen: "How much of a limit is used, such as a plan's entries.",
        notWhen: [
          { when: "it is a run of stages", use: { StageTrack } },
          { when: "something is loading", use: { QueryState } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ProgressIndicator>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Danger: Story = { args: { tone: "danger", label: "Storage used", max: 100, value: 92 } };
