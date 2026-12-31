import type { StoryObj } from "@storybook/react-vite";
import { Countdown } from "./countdown";
import { DateDisplay } from "./date-time";
import { Notice } from "./notice";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Countdown",
  component: Countdown,
  args: { label: "Picks close in", now: new Date("2026-04-07T12:00:00Z"), until: "2026-04-09T11:30:00Z" },
  parameters: {
    inventory: [
      {
        piece: { Countdown },
        kind: "primitive",
        job: "Days, hours and minutes to a time, heard as one timer.",
        useWhen: "A deadline is counted down, such as when entries close.",
        notWhen: [
          { when: "a date or time is only shown", use: { DateDisplay } },
          { when: "the deadline is a warning the reader must act on", use: { Notice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Countdown>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Inverse: Story = {
  args: { tone: "inverse" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};
export const InverseAccent: Story = {
  args: { tone: "inverseAccent" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};
