import type { StoryObj } from "@storybook/react-vite";
import { YearPicker } from "./year-picker";
import { FilterPicker } from "./filter-picker";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/YearPicker",
  component: YearPicker,
  args: { onChange: () => undefined, value: 2026, years: [2026, 2025, 2024, 2023] },
  parameters: {
    inventory: [
      {
        piece: { YearPicker },
        kind: "primitive",
        job: "The one season picker: the FilterPicker labelled \"Season\".",
        useWhen: "A page or view is filtered by season. Give it `param` and it keeps the year in the address itself; `value` with `onChange` leaves that to the page.",
        notWhen: [
          { when: "the filter is anything but the season", use: { FilterPicker } },
        ],
        builtFrom: [{ FilterPicker }],
      },
    ],
  },
} satisfies GalleryMeta<typeof YearPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The one "Season" picker, used in a header's `tabsEnd`. */
export const Default: Story = {};
