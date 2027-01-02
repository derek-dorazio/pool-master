import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { PartPicker, type PartPickerOption } from "./part-picker";
import { ViewFilter } from "./view-filter";
import { FilterPicker } from "./filter-picker";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const THREE = [{ label: "East", value: "east" }, { label: "West", value: "west" }, { label: "Finals", value: "finals" }];
const FIVE = [
  { label: "South", value: "south" }, { label: "East", value: "east" }, { label: "West", value: "west" },
  { label: "Midwest", value: "midwest" }, { label: "Final Four", value: "final" },
];

function Held({ options }: { options: readonly PartPickerOption[] }) {
  const [value, setValue] = useState(options[0]?.value ?? "");
  return <PartPicker label="Region" onChange={setValue} options={options} value={value} />;
}

const meta = {
  title: "Navigation/PartPicker",
  component: PartPicker,
  args: { label: "Region", onChange: () => undefined, options: THREE, value: "east" },
  parameters: {
    inventory: [
      {
        piece: { PartPicker },
        kind: "composite",
        job: "Chooses which part of one section is shown, where the number of parts comes from data: two to four are the section switch, more are the filter picker.",
        useWhen: "One section shows one part at a time and the parts come from the API, such as a bracket's regions on a phone.",
        notWhen: [
          { when: "the views are a short, fixed set of one list or card", use: { ViewFilter } },
          { when: "the choice changes what a whole page shows, such as a season", use: { FilterPicker } },
        ],
        builtFrom: [{ ViewFilter }, { FilterPicker }],
      },
    ],
  },
} satisfies GalleryMeta<typeof PartPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Up to four parts: the switch. */
export const Switch: Story = { render: () => <Held options={THREE} /> };
/** Five or more: the picker. */
export const Picker: Story = { render: () => <Held options={FIVE} /> };
