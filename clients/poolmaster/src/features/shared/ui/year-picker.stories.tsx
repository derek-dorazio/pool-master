import type { StoryObj } from "@storybook/react-vite";
import { YearPicker } from "./year-picker";
import { FilterPicker } from "./filter-picker";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/YearPicker",
  component: YearPicker,
  args: { onChange: () => undefined, value: 2026, years: [{ year: 2026, isClosed: false }, { year: 2025, isClosed: false }, { year: 2024, isClosed: true }, { year: 2023, isClosed: true }] },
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

/** The one "Season" picker, given to a page's header as its `picker`. The years still open say so. */
export const Default: Story = {};
/** Years whose read does not say whether they are closed: none is marked. */
export const NothingSaidOfTheYears: Story = { args: { years: [{ year: 2026 }, { year: 2025 }] } };
