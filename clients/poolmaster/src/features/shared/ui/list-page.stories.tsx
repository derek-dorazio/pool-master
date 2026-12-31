import type { StoryObj } from "@storybook/react-vite";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router";
import { ApiError } from "@/lib/errors";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { DataGrid } from "./data-grid";
import type { DataGridColumns } from "./data-grid-filters";
import { ListPage, ListSection } from "./list-page";
import { ReadOnlyDetailModal } from "./modal-templates";
import { CreateButton } from "./named-buttons";
import { Page } from "./page";
import { QueryState } from "./read-states";
import { SectionCard } from "./section-card";
import { SimpleTable } from "./simple-table";
import { Text } from "./text";

const meta = {
  title: "Page/ListPage",
  parameters: {
    inventory: [
      {
        piece: { ListPage },
        kind: "composite",
        job: "A page that is one list of things: its header with Create, over a table given as data (read, columns, views, what a row opens, its menu). It runs the read, keeps the header, views, search and count line in place while the rows load, fail or are none, says how to begin when the list has never held any, and keeps a row's open dialog in the link.",
        useWhen: "The page's body is one list that can grow, such as a league's contests.",
        notWhen: [
          { when: "the list stands beside other sections", use: { ListSection } },
          { when: "the list is short and is not searched or sorted", use: { SectionCard } },
          { when: "it is a leaderboard, or its rows stand under group headings", use: { DataGrid } },
        ],
        builtFrom: [{ Page }, { DataGrid }, { CreateButton }],
      },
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

type Pool = { id: string; name: string; pickedBy: string; status: "DRAFT" | "OPEN" | "ACTIVE" };

const POOLS: Pool[] = [
  { id: "masters", name: "Masters Pool", pickedBy: "Tiered", status: "OPEN" },
  { id: "derby", name: "Derby Pool", pickedBy: "Budget", status: "ACTIVE" },
  { id: "bowls", name: "Bowl Pick'em", pickedBy: "Pick'em", status: "DRAFT" },
];

const COLUMNS: DataGridColumns<Pool> = [
  { accessorKey: "name", header: "Contest", meta: { type: { kind: "name", detail: ({ pickedBy }) => ({ kind: "text", text: pickedBy }) } } },
  { accessorKey: "status", header: "Status", meta: { type: { kind: "status", enumName: "ContestStatus" } } },
];

/** Stands in for a generated read and its named options. */
const poolsRead = (name: string, send: () => Promise<Pool[]>) => queryOptions({ queryKey: ["story", "list-page", name], queryFn: send, retry: false });
const loaded = poolsRead("rows", () => Promise.resolve(POOLS));

/** What a row's dialog reads for itself, by the id the list hands it. */
function PoolDialog({ close, rowId }: { close: () => void; rowId: string }) {
  const pool = useQuery(queryOptions({ queryKey: ["story", "list-page", "one", rowId], queryFn: () => Promise.resolve(POOLS.find(({ id }) => id === rowId) ?? null), retry: false }));
  return (
    <ReadOnlyDetailModal
      detailContent={(
        <QueryState empty="This contest is not there." isEmpty={(answer) => answer === null} query={pool}>
          {(answer) => <Text>{answer?.name}</Text>}
        </QueryState>
      )}
      onCancel={close}
      onOpenChange={close}
      open
      title="Contest"
    />
  );
}

function poolsPage(read: ReturnType<typeof poolsRead>) {
  return (
    <ListPage<Pool>
      columns={COLUMNS}
      create={{ label: "Create contest", to: "/contests/new" }}
      empty="No contests yet."
      failed="We couldn't load the contests."
      header={{ title: "Contests" }}
      loading="Loading contests..."
      read={read}
      row={{ to: ({ id }) => `/contests/${id}` }}
      rowActions={({ id }) => [{ label: "View as members see it", to: `/contests/${id}/view` }]}
      rowName={({ name }) => name}
      rowNoun="page.shared.gridRowContest"
      search="Find a contest"
      testId="pools"
    />
  );
}

/** Rows that lead to a page, each with its menu; Create ends the header. */
export const Rows: StoryObj = { render: () => poolsPage(loaded) };
export const Loading: StoryObj = { render: () => poolsPage(poolsRead("loading", () => new Promise<Pool[]>(() => undefined))) };
export const Failed: StoryObj = { render: () => poolsPage(poolsRead("failed", () => Promise.reject(new ApiError({ error: { code: "INTERNAL_ERROR", message: "" } }, 500)))) };
export const Empty: StoryObj = { render: () => poolsPage(poolsRead("empty", () => Promise.resolve([]))) };
/** A list that has never held anything: a title and how to begin, with no table, count or search to control nothing. */
export const NothingYet: StoryObj = {
  render: () => (
    <ListPage<Pool>
      columns={COLUMNS}
      create={{ label: "Create contest", to: "/contests/new" }}
      firstUse={{ title: "No contests yet", body: "Create the first contest for this league." }}
      header={{ title: "Contests" }}
      read={poolsRead("nothing-yet", () => Promise.resolve([]))}
      rowNoun="page.shared.gridRowContest"
      search="Find a contest"
      testId="pools"
    />
  ),
};
export const OnAPhone: StoryObj = { render: () => poolsPage(loaded), globals: { viewport: { value: "phone", isRotated: false } } };

/** Puts the story at a link that names a row, as if it had been opened from one. */
function AtLink({ children, row }: { children: ReactNode; row: string }) {
  const [searchParams] = useSearchParams();
  const [isThere, setIsThere] = useState(false);
  if (!isThere && searchParams.has("grid-row")) setIsThere(true);
  return isThere ? children : <Navigate replace to={`?grid-row=${row}`} />;
}

/** A row that opens a dialog, opened by its link. The dialog reads what it shows by the row's id. */
export const RowOpenFromItsLink: StoryObj = {
  render: () => (
    <AtLink row="masters">
      <ListPage<Pool>
        columns={COLUMNS}
        empty="No contests yet."
        header={{ title: "Contests" }}
        read={loaded}
        row={{ dialog: (rowId, close) => <PoolDialog close={close} rowId={rowId} /> }}
        rowNoun="page.shared.gridRowContest"
        testId="pools"
      />
    </AtLink>
  ),
};

/** The list as a section, with its Create in the title bar. */
export const AsASection: StoryObj = {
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
