import type { StoryObj } from "@storybook/react-vite";
import { Countdown } from "./countdown";
import { DateDisplay } from "./date-time";
import { Notice } from "./notice";
import { TimeUntil } from "./time-until";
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
        job: "The boxes TimeUntil draws, heard as one timer.",
        useWhen: "Only League Home's hero, until its list says when it was answered.",
        notWhen: [
          { when: "a page counts down to a time", use: { TimeUntil } },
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
