import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { DataGrid } from "./data-grid";
import { OnlyMineSwitch } from "./only-mine-switch";
import { Switch } from "./switch";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";

/** The page's part: it holds the choice, and would hand it to its read. */
function Held() {
  const [isOn, setIsOn] = useState(false);
  return <OnlyMineSwitch isOn={isOn} onChange={setIsOn} />;
}

const meta = {
  title: "Content/OnlyMineSwitch",
  component: Held,
  parameters: {
    inventory: [
      {
        piece: { OnlyMineSwitch },
        kind: "primitive",
        job: "The \"My entries\" switch over a list: on, the read answers only the viewer's entries, each at its real place.",
        useWhen: "A list of entries that is not a DataGrid holds one of the viewer's, and its read takes \"only mine\".",
        notWhen: [
          { when: "the list is a DataGrid, whose onlyMine draws it", use: { DataGrid } },
          { when: "it is another way of looking at the list", use: { ViewFilter } },
          { when: "it is a setting that saves", use: { Switch } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Held>;

export default meta;

export const MyEntries: StoryObj<typeof meta> = {};
