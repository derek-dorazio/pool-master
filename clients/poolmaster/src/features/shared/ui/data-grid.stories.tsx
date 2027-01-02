import type { StoryObj } from "@storybook/react-vite";
import type { ColumnDef } from "@tanstack/react-table";
import { DataGrid, type DataGridRowTone, type DataGridViews } from "./data-grid";
import { CountPeek } from "./count-peek";
import { optionsFromLabels } from "../../../test/data-grid-options";
import { DataGridCell } from "./data-grid-cell";
import { DataGridColumnFilter } from "./data-grid-column-filter";
import { DataGridFilterSummary } from "./data-grid-filter-summary";
import { DataGridSortButton } from "./data-grid-sort-button";
import { FactList } from "./fact-list";
import { ListPage } from "./list-page";
import { ListSection } from "./list-section";
import { SectionCard } from "./section-card";
import { SimpleTable } from "./simple-table";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Member = { id: string; name: string; memberLabel: string; entries: number };

const MEMBERS: Member[] = Array.from({ length: 32 }, (_, index) => ({
  id: String(index + 1),
  name: ["Sam Rivera", "Alex Chen", "Jordan Lee", "Casey Park"][index % 4] + ` ${index + 1}`,
  memberLabel: index === 0 ? "Owner" : "Member",
  entries: (index * 7) % 5,
}));

const COLUMNS: ColumnDef<Member>[] = [
  { accessorKey: "name", header: "Name", meta: { type: { kind: "text" } } },
  { accessorKey: "memberLabel", header: "Role", meta: { type: { kind: "text" } } },
  { accessorKey: "entries", header: "Entries", meta: { type: { kind: "number" } } },
];

function MembersGrid(props: { showColumnFilters?: boolean; withSearch?: boolean }) {
  const { withSearch = true, ...rest } = props;
  return (
    <DataGrid
      columns={COLUMNS}
      data={MEMBERS}
      emptyMessage="No members match."
      rowNoun="page.shared.gridRowUser"
      getRowId={(member) => member.id}
      {...(withSearch ? { search: { label: "Search members" } } : {})}
      {...rest}
    />
  );
}

const meta = {
  title: "Tables/DataGrid",
  component: MembersGrid,
  parameters: {
    inventory: [
      {
        piece: { DataGrid },
        kind: "composite",
        job: "A table with search, sort and filters. A column names the kind of thing it holds (text, enum, yes or no, number, date, name, status, figure, picked team, a count that opens what it counts; a count that opens nothing is a number) and the grid draws, sorts and filters it. It never pages, prints its own row count, and keeps its filters and sort in the page link. Given `views` it draws the list switch in its header, counts each view and narrows its rows.",
        useWhen: "A list that can grow, or one that needs search, sorting or filters.",
        notWhen: [
          { when: "the page is the list", use: { ListPage } },
          { when: "a count's names answer \"who?\"", use: { CountPeek } },
          { when: "the list is one section of a page", use: { ListSection } },
          { when: "it is a small fixed table, such as a top five or a plan comparison", use: { SimpleTable } },
          { when: "it is a few facts about one thing", use: { FactList } },
          { when: "the rows open or act inside a section of a page", use: { SectionCard } },
        ],
        builtFrom: [{ ViewFilter }, { DataGridCell }, { DataGridColumnFilter }, { DataGridFilterSummary }, { DataGridSortButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof MembersGrid>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A table that needs search or sorting. Every row shows; the search and filters narrow them. */
export const Search: Story = {};
export const ColumnFilters: Story = { args: { showColumnFilters: true, withSearch: false } };

const MEMBER_VIEWS: DataGridViews<(typeof MEMBERS)[number]> = {
  label: "Members to show",
  param: "show",
  choices: [
    { label: "All", value: "all" },
    { label: "Owners", value: "owners", empty: "No owners yet." },
  ],
  shows: (member, view) => view === "all" || member.memberLabel === "Owner",
};

function MembersWithViews() {
  return (
    <DataGrid
      columns={COLUMNS}
      data={MEMBERS}
      emptyMessage="No members match."
      rowNoun="page.shared.gridRowUser"
      getRowId={(member) => member.id}
      search={{ label: "Find a member" }}
      showColumnFilters={false}
      views={MEMBER_VIEWS}
    />
  );
}

/** A manage list: the views at the left of the card's header, the search at its right. */
export const ViewsAndSearch: StoryObj = { render: () => <MembersWithViews /> };

const EVENT_STATUS = { DRAFT: "Draft", SCHEDULED: "Scheduled", IN_PROGRESS: "In progress", COMPLETED: "Completed", CANCELLED: "Cancelled" };
const ISSUES = { SYNC: "Sync", RELEASE: "Release", LINKING: "Linking", FINDINGS: "Findings" };

type SportEvent = { id: string; name: string; stage: keyof typeof EVENT_STATUS; issues: string[]; field?: number };

const EVENTS: SportEvent[] = [
  { id: "1", name: "Arnold Palmer Invitational", stage: "DRAFT", issues: ["LINKING"], field: 72 },
  { id: "2", name: "Genesis Invitational", stage: "SCHEDULED", issues: [], field: 70 },
  { id: "3", name: "Phoenix Open", stage: "SCHEDULED", issues: ["SYNC", "RELEASE"], field: 132 },
  { id: "4", name: "Pebble Beach Pro-Am", stage: "DRAFT", issues: [] },
  { id: "5", name: "The American Express", stage: "COMPLETED", issues: ["FINDINGS"], field: 156 },
  { id: "6", name: "The Sentry", stage: "CANCELLED", issues: [], field: 59 },
];

const EVENT_COLUMNS: ColumnDef<SportEvent>[] = [
  { accessorKey: "name", header: "Name", meta: { type: { kind: "text" } } },
  {
    accessorKey: "stage",
    header: "Status",
    meta: { type: { kind: "enum", values: optionsFromLabels(EVENT_STATUS), initial: ["DRAFT", "SCHEDULED"] } },
    cell: ({ getValue }) => EVENT_STATUS[getValue<keyof typeof EVENT_STATUS>()],
  },
  {
    accessorKey: "issues",
    header: "Issues",
    enableSorting: false,
    meta: { type: { kind: "enum", values: optionsFromLabels(ISSUES), manyPerCell: true } },
    cell: ({ getValue }) => getValue<string[]>().map((issue) => ISSUES[issue as keyof typeof ISSUES]).join(", ") || "—",
  },
  { accessorKey: "field", header: "Field", meta: { type: { kind: "number" } } },
];

/**
 * Sort and filter from the header: ⇅ sorts (blanks last), the funnel opens the column's filter
 * over the rows. Status is an enum column that starts on Draft and Scheduled; Issues holds several
 * values per cell, so its filter offers Match any or Match all.
 */
export const HeaderFilters: StoryObj = {
  render: () => <DataGrid columns={EVENT_COLUMNS} data={EVENTS} emptyMessage="No events match." rowNoun="page.shared.gridRowEvent" getRowId={(event) => event.id} />,
};

const EXPLAINED_COLUMNS: ColumnDef<Member>[] = [
  { accessorKey: "name", header: "Name", meta: { info: "The member's display name in the league.", type: { kind: "text" } } },
  { accessorKey: "memberLabel", header: "Role", meta: { info: "Owners run the league; members play in it.", type: { kind: "text" } } },
  { accessorKey: "entries", header: "Entries", meta: { type: { kind: "number" } } },
];

/**
 * A column that explains itself shows an (i) after its name. A row that leads to a page ends in
 * a ›; a row that opens a dialog ends in a ⤢ button. The whole row is still the click target.
 */
export const ColumnInfoAndRowIcons: StoryObj = {
  render: () => (
    <div className="space-y-6">
      <DataGrid
        columns={EXPLAINED_COLUMNS}
        data={MEMBERS.slice(0, 4)}
        emptyMessage="No members match."
        rowNoun="page.shared.gridRowUser"
        getRowId={(member) => member.id}
        getRowLink={(member) => `/members/${member.id}`}
      />
      <DataGrid
        columns={EXPLAINED_COLUMNS}
        data={MEMBERS.slice(4, 8)}
        emptyMessage="No members match."
        rowNoun="page.shared.gridRowUser"
        getRowId={(member) => member.id}
        openRowDialog={() => undefined}
      />
    </div>
  ),
};

type QueuedJob = { id: string; what: string; queuedAt: string };

const HOUR_MS = 60 * 60_000;
const QUEUED_JOBS: QueuedJob[] = [
  { id: "1", what: "Live scores", queuedAt: new Date(Date.now() - HOUR_MS).toISOString() },
  { id: "2", what: "Fields", queuedAt: new Date(Date.now() - 6 * HOUR_MS).toISOString() },
  { id: "3", what: "Event list", queuedAt: new Date(Date.now() - 3 * 24 * HOUR_MS).toISOString() },
];

const QUEUED_JOB_COLUMNS: ColumnDef<QueuedJob>[] = [
  {
    accessorKey: "queuedAt",
    header: "Started",
    meta: { type: { kind: "datetime", direction: "past", initial: { kind: "relative", toward: "past", amount: 1, unit: "d" } } },
  },
  { accessorKey: "what", header: "What", meta: { type: { kind: "text" } } },
];

/**
 * A date column can open on a span, as Activity's Started opens on the past day: the job queued
 * three days ago shows once the filter is cleared. A Past span reaches up to now, so a row that
 * arrives later still shows.
 */
export const DateColumnOpensOnSpan: StoryObj = {
  render: () => <DataGrid columns={QUEUED_JOB_COLUMNS} data={QUEUED_JOBS} emptyMessage="No jobs match." rowNoun="page.shared.gridRowJob" getRowId={(job) => job.id} />,
};

type Start = { id: string; name: string; tone: DataGridRowTone | undefined };

const TONED_STARTS: Start[] = [
  { id: "danger", name: "Not live after start", tone: "danger" },
  { id: "warning", name: "Within the hour", tone: "warning" },
  { id: "active", name: "Live", tone: "active" },
  { id: "info", name: "Postponed", tone: "info" },
  { id: "plain", name: "Upcoming", tone: undefined },
  { id: "muted", name: "Final", tone: "muted" },
];

/** Rows highlighted by where each stands (`rowTone`), such as Upcoming starts: one row in each tone, and one plain. */
export const RowTones: StoryObj = {
  render: () => (
    <DataGrid
      columns={[{ accessorKey: "name", header: "Watch", meta: { type: { kind: "text" } } }] satisfies ColumnDef<Start>[]}
      data={TONED_STARTS}
      emptyMessage="Nothing to watch."
      rowNoun="page.shared.gridRowStart"
      getRowId={(start) => start.id}
      rowTone={(start) => start.tone}
      showColumnFilters={false}
    />
  ),
};
