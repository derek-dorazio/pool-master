import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { DataGrid } from "./data-grid";
import type { DataGridColumns } from "./data-grid-filters";
import { ListPage } from "./list-page";
import { ListSection } from "./list-section";
import { CreateButton } from "./named-buttons";
import { SectionCard } from "./section-card";
import { SimpleTable } from "./simple-table";

const meta = {
  title: "Sections/ListSection",
  parameters: {
    inventory: [
      {
        piece: { ListSection },
        kind: "composite",
        job: "The same list as ListPage, as one section of a page: its title, (i) and Create in the title bar, the table under it.",
        useWhen: "A list that can grow and stands beside other sections, such as a league's waiting invites.",
        notWhen: [
          { when: "the page is the list", use: { ListPage } },
          { when: "the list is short and its rows only open or act", use: { SectionCard } },
          { when: "it is a small fixed table", use: { SimpleTable } },
        ],
        builtFrom: [{ SectionCard }, { DataGrid }, { CreateButton }],
      },
    ],
  },
} satisfies GalleryMeta<unknown>;

export default meta;

type Pool = { id: string; name: string };

const COLUMNS: DataGridColumns<Pool> = [{ accessorKey: "name", header: "Contest", meta: { type: { kind: "name" } } }];

/** Stands in for a generated read and its named options. */
const loaded = queryOptions({
  queryKey: ["story", "list-section"],
  queryFn: () => Promise.resolve([{ id: "masters", name: "Masters Pool" }, { id: "derby", name: "Derby Pool" }]),
  retry: false,
});

/** The list as a section, with its Create in the title bar. */
export const Rows: StoryObj = {
  render: () => (
    <ListSection<Pool>
      columns={COLUMNS}
      create={{ label: "Create contest", to: "/contests/new" }}
      empty="No contests yet."
      help="Finished contests are under History."
      read={loaded}
      rowNoun="page.shared.gridRowContest"
      testId="pools"
      title="Contests"
    />
  ),
};
