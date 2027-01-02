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
        job: "A labelled drop-down filter, its choices flat or in named groups with a short pinned group first.",
        useWhen: "A choice from data, or from more than four: for every tab or the whole page (the page header's `picker`), for the chosen view of a grid (`viewFilter`), or for one section (the end of its title row); on a phone, in place of a ChoiceList column. `param` keeps the choice in the address, options with `to` each go to their own link, and `value` with `onChange` leaves it to the page.",
        notWhen: [
          { when: "the filter is the season", use: { YearPicker } },
          { when: "it is two to four fixed views of one list or card", use: { ViewFilter } },
          { when: "the choice is saved with a form", use: { FormField } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FilterPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A page filter with grouped choices, given to a page's header as its `picker`. */
export const Grouped: Story = {};

/** A flat list of choices, as the Season picker uses. */
export const Flat: Story = {
  args: { label: "Season", options: [{ label: "2026", value: "2026" }, { label: "2025", value: "2025" }], value: "2026" },
};

/**
 * Choices that are links, for a set that comes from data: a pinned group first, an "All golf" line in
 * each group, and a mark written as words after the name. A phone shows this in place of a side column.
 */
export const LinksWithPinnedGroup: Story = {
  render: () => (
    <FilterPicker
      label="Sport"
      options={[
        { isChosen: false, label: "All sports", to: "?" },
        { label: "Your leagues", options: [{ isChosen: true, label: "PGA TOUR", mark: "has a contest", to: "?sport=golf&league=pga-tour" }] },
        { label: "Golf", options: [
          { isChosen: false, label: "All golf", to: "?sport=golf" },
          { isChosen: true, label: "PGA TOUR", mark: "has a contest", to: "?sport=golf&league=pga-tour" },
          { isChosen: false, label: "LPGA Tour", to: "?sport=golf&league=lpga-tour" },
        ] },
        { label: "Soccer", options: [{ isChosen: false, label: "All soccer", to: "?sport=soccer" }, { isChosen: false, label: "Premier League", to: "?sport=soccer&league=premier-league" }] },
      ]}
    />
  ),
};

/** The choice kept in the address by the picker itself. */
export const KeptInTheAddress: Story = {
  render: () => <FilterPicker label="Season" options={[{ label: "2026", value: "2026" }, { label: "2025", value: "2025" }]} param="year" />,
};
