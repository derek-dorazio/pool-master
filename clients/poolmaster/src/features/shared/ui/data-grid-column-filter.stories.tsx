import type { StoryObj } from "@storybook/react-vite";
import type { ColumnDef } from "@tanstack/react-table";
import { DataGrid } from "./data-grid";
import { optionsFromLabels } from "../../../test/data-grid-options";
import { DataGridColumnFilter } from "./data-grid-column-filter";
import { FilterPicker } from "./filter-picker";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Team = { id: string; name: string; conference: string };

const CONFERENCES = { EAST: "East", WEST: "West" };
const TEAMS: Team[] = [
  { id: "1", name: "Boston Celtics", conference: "EAST" },
  { id: "2", name: "Denver Nuggets", conference: "WEST" },
  { id: "3", name: "New York Knicks", conference: "EAST" },
];
const COLUMNS: ColumnDef<Team>[] = [
  { accessorKey: "name", header: "Team", meta: { type: { kind: "text" } } },
  {
    accessorKey: "conference",
    header: "Conference",
    meta: { type: { kind: "enum", values: optionsFromLabels(CONFERENCES) } },
    cell: ({ getValue }) => CONFERENCES[getValue<keyof typeof CONFERENCES>()],
  },
];

function ConferenceFilter() {
  return <DataGrid columns={COLUMNS} data={TEAMS} emptyMessage="No teams match." rowNoun="page.shared.gridRowTeam" getRowId={(team) => team.id} />;
}

const meta = {
  title: "Tables/DataGridColumnFilter",
  component: ConferenceFilter,
  parameters: {
    inventory: [
      {
        piece: { DataGridColumnFilter },
        kind: "primitive",
        job: "The funnel in a DataGrid column's header and the filter it opens. DataGrid's own part.",
        useWhen: "Never from a page: DataGrid draws it for each column that states its type.",
        notWhen: [
          { when: "a page needs a table that filters", use: { DataGrid } },
          { when: "a filter changes the whole page", use: { FilterPicker } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ConferenceFilter>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A `DataGrid` column's filter, drawn by its header's funnel: Conference is an enum column (a checkbox
 * per value), Team a text column (contains).
 */
export const EnumAndText: Story = {};
