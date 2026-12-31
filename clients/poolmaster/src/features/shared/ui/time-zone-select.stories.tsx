import type { StoryObj } from "@storybook/react-vite";
import { TimeZoneSelect } from "./time-zone-select";
import { DateTimeField } from "./date-time";
import { FilterPicker } from "./filter-picker";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/TimeZoneSelect",
  component: TimeZoneSelect,
  args: { "aria-label": "Time zone", value: "America/New_York" },
  parameters: {
    inventory: [
      {
        piece: { TimeZoneSelect },
        kind: "primitive",
        job: "The time zone drop-down, US zones first.",
        useWhen: "A form takes a time zone.",
        notWhen: [
          { when: "a date and time is entered", use: { DateTimeField } },
          { when: "it is a filter", use: { FilterPicker } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof TimeZoneSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
