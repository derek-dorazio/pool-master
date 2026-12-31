import type { StoryObj } from "@storybook/react-vite";
import { FilterPicker } from "./filter-picker";
import { FormField } from "./form-field";
import { ViewFilter } from "./view-filter";
import { YearPicker } from "./year-picker";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/FilterPicker",
  component: FilterPicker,
  args: {
    label: "Sport",
    onChange: () => undefined,
    options: [
      { label: "All sports", value: "" },
      { label: "Golf", options: [{ label: "All golf", value: "golf" }, { label: "PGA TOUR", value: "golf/pga-tour" }] },
      { label: "Soccer", options: [{ label: "All soccer", value: "soccer" }, { label: "Premier League", value: "soccer/premier-league" }] },
    ],
    value: "",
  },
  parameters: {
    inventory: [
      {
        piece: { FilterPicker },
        kind: "primitive",
        job: "A labelled drop-down filter.",
        useWhen: "A filter changes every tab or the whole page (the header's `tabsEnd`), or the chosen view of a grid (`views.end`); otherwise it sits at the end of its section's title row.",
        notWhen: [
          { when: "the filter is the season", use: { YearPicker } },
          { when: "it narrows one list by a few named views", use: { ViewFilter } },
          { when: "the choice is saved with a form", use: { FormField } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FilterPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A page filter with grouped choices, used in a header's `tabsEnd`. */
export const Grouped: Story = {};

/** A flat list of choices, as the Season picker uses. */
export const Flat: Story = {
  args: { label: "Season", options: [{ label: "2026", value: "2026" }, { label: "2025", value: "2025" }], value: "2026" },
};
