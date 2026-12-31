import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { ViewFilter } from "./view-filter";
import { FilterPicker } from "./filter-picker";
import { PageTabs } from "./page-tabs";
import { Switch } from "./switch";
import type { GalleryMeta } from "../../../../.storybook/inventory";

function InvitesViews() {
  const [value, setValue] = useState("pending");
  return (
    <ViewFilter
      aria-label="Invites to show"
      onChange={setValue}
      options={[
        { label: "Pending", value: "pending" },
        { label: "Expired", value: "expired" },
      ]}
      value={value}
    />
  );
}

const meta = {
  title: "Navigation/ViewFilter",
  component: InvitesViews,
  parameters: {
    inventory: [
      {
        piece: { ViewFilter },
        kind: "primitive",
        job: "Which rows a list shows (Active or History, Pending or Expired), as quiet underlined choices: a radio group with one Tab stop.",
        useWhen: "It narrows one list; in a DataGrid it goes in `views`.",
        notWhen: [
          { when: "it opens another view or page", use: { PageTabs } },
          { when: "it is a drop-down filter for the whole page", use: { FilterPicker } },
          { when: "it is one setting, on or off", use: { Switch } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof InvitesViews>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Which rows a list shows, one choice at a time. In a `DataGrid` it sits in the card's header through `views`. */
export const InvitesToShow: Story = {};
