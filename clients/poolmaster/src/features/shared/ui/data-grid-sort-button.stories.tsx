import type { StoryObj } from "@storybook/react-vite";
import type { SortDirection } from "@tanstack/react-table";
import { useState } from "react";
import { DataGridSortButton } from "./data-grid-sort-button";
import { DataGrid } from "./data-grid";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const NEXT: Record<string, false | SortDirection> = { false: "asc", asc: "desc", desc: false };

function SortableHeader() {
  const [direction, setDirection] = useState<false | SortDirection>(false);
  return (
    <div className="group/header inline-flex text-xs uppercase text-muted-foreground">
      <DataGridSortButton direction={direction} onClick={() => setDirection(NEXT[String(direction)])} testId="story-sort" tone="plain">
        Starts
      </DataGridSortButton>
    </div>
  );
}

const meta = {
  title: "Tables/DataGridSortButton",
  component: SortableHeader,
  parameters: {
    inventory: [
      {
        piece: { DataGridSortButton },
        kind: "primitive",
        job: "A DataGrid column header that sorts on a press. DataGrid's own part.",
        useWhen: "Never from a page: DataGrid draws it for each column that states its type.",
        notWhen: [
          { when: "a page needs a table that sorts", use: { DataGrid } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SortableHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A `DataGrid` column's name as its sort button: click for ascending, descending, then off. */
export const Cycle: Story = {};
