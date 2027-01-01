import type { StoryObj } from "@storybook/react-vite";
import { DateDisplay } from "./date-time";
import { Notice } from "./notice";
import { TimeUntil } from "./time-until";
import type { GalleryMeta } from "../../../../.storybook/inventory";

/** Answered as the gallery opens, so the figures below hold for a minute. */
const asOf = { answeredAt: "2026-04-07T12:00:00Z", receivedAt: performance.timeOrigin + performance.now() };

const meta = {
  title: "Content/TimeUntil",
  component: TimeUntil,
  args: { asOf, form: "short", until: "2026-04-10T02:30:00Z" },
  parameters: {
    inventory: [
      {
        piece: { TimeUntil },
        kind: "primitive",
        job: "How long until a time, kept up to date: boxes, \"2d 14h\", or \"in 6 days\".",
        useWhen: "A page says how far off a time is, such as when entries close or an event starts.",
        notWhen: [
          { when: "a date or time is only shown", use: { DateDisplay } },
          { when: "the deadline is a warning the reader must act on", use: { Notice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof TimeUntil>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Short: Story = {};
export const LastMinute: Story = { args: { until: "2026-04-07T12:00:50Z" } };
/** Alone it starts with a capital; after a label it reads on from it. */
export const Days: Story = { args: { form: "days", until: "2026-04-13T12:00:00Z" } };
export const DaysAfterALabel: Story = { args: { form: "days", label: "Entries close", until: "2026-04-13T12:00:00Z" } };
export const Weeks: Story = { args: { form: "days", until: "2026-04-30T12:00:00Z" } };
export const Boxes: Story = { args: { form: "boxes", label: "Entries close in" } };
export const BoxesWithACaption: Story = { args: { form: "boxes", label: "Entries close in", caption: "until entries close" } };
export const BoxesOnNavy: Story = {
  args: { form: "boxes", label: "Entries close in", tone: "inverse" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};
export const BoxesOnTheOpenHero: Story = {
  args: { form: "boxes", label: "Entries close in", tone: "inverseAccent" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};
