import type { StoryObj } from "@storybook/react-vite";
import { DateDisplay, DateTimeField } from "./date-time";
import { TimeUntil } from "./time-until";
import { TimeZoneSelect } from "./time-zone-select";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/DateDisplay",
  component: DateDisplay,
  args: { value: "2026-04-09T11:30:00Z" },
  parameters: {
    inventory: [
      {
        piece: { DateDisplay },
        kind: "primitive",
        job: "A date or time in the viewer's zone and format.",
        useWhen: "Any date or time shown on screen.",
        notWhen: [
          { when: "it is the time left until something", use: { TimeUntil } },
          { when: "the date and time is entered", use: { DateTimeField } },
        ],
      },
      {
        piece: { DateTimeField },
        kind: "primitive",
        job: "A date and time entry box in the member's zone.",
        useWhen: "A form takes a date and time.",
        notWhen: [
          { when: "the date is shown, not entered", use: { DateDisplay } },
          { when: "a time zone is chosen", use: { TimeZoneSelect } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof DateDisplay>;

export default meta;
type Story = StoryObj<typeof meta>;

/** In the viewer's locale and time zone, with the zone named. */
export const DateAndTime: Story = {};
export const DateOnly: Story = { args: { timeStyle: null } };
export const Missing: Story = { args: { value: null } };
export const Field: StoryObj = { render: () => <DateTimeField aria-label="Picks close" /> };
