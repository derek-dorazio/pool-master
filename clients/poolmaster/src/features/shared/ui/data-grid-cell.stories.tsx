import type { StoryObj } from "@storybook/react-vite";
import type { ColumnDef } from "@tanstack/react-table";
import { ContestStatus, ContestStatusOrder, InvitationState, LeaguePlan, LeaguePlanOrder, PickOutcome } from "@poolmaster/contract";
import { enumLabel } from "@poolmaster/contract/display-strings";
import { LinkButton } from "./button";
import { DataGrid } from "./data-grid";
import { DataGridCell } from "./data-grid-cell";
import { FactValue, type FactPeek } from "./fact-kinds";
import { PeekCard } from "./details-peek";
import { RowActionsMenu } from "./row-actions-menu";
import { actionOf } from "./action-of";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Pool = { id: string; name: string; event: string; status: ContestStatus };

const POOLS: Pool[] = [
  { id: "1", name: "Bracket Busters", event: "March bracket", status: ContestStatus.ACTIVE },
  { id: "2", name: "Sunday Pick'em", event: "Week 4", status: ContestStatus.OPEN },
  { id: "3", name: "Fairway Five", event: "Spring classic", status: ContestStatus.COMPLETED },
];

type Entry = { id: string; name: string; team: string; place: number | null; placeText: string | null; totalText: string | null; max: number; champion: { name: string; seed: number | null; outcome: PickOutcome } | null };

const ENTRIES: Entry[] = [
  { id: "1", name: "Chalk All The Way", team: "Casey Crushers", place: 1, placeText: "1", totalText: "1,240.5", max: 1920, champion: { name: "Duke", outcome: PickOutcome.CORRECT, seed: 1 } },
  { id: "2", name: "The Longest Entry Name Anyone Has Typed", team: "Birdie Bandits", place: 2, placeText: "T2", totalText: "1,180", max: 1760, champion: { name: "Gonzaga", outcome: PickOutcome.PENDING, seed: 3 } },
  { id: "3", name: "Upset City", team: "Rough Riders", place: 2, placeText: "T2", totalText: "1,180", max: 1640, champion: { name: "Houston", outcome: PickOutcome.BUSTED, seed: null } },
  { id: "4", name: "Late Starter", team: "Casey Crushers", place: null, placeText: null, totalText: null, max: 1920, champion: null },
];

/** The team the story's viewer owns. */
const MY_TEAM = "Birdie Bandits";

function teamPeek({ id, name, team }: Entry): FactPeek {
  return { children: <PeekCard facts={[{ label: "Owner", value: "Sam Rivera" }]} title={team} />, label: `About ${name}`, testId: `peek-${id}` };
}

const LEADERBOARD: ColumnDef<Entry>[] = [
  { accessorKey: "place", header: "Place", enableSorting: false, meta: { type: { kind: "figure", text: (entry) => entry.placeText } } },
  {
    accessorKey: "name",
    header: "Entry",
    enableSorting: false,
    meta: { pinned: "start", type: { kind: "name", isMine: (entry) => entry.team === MY_TEAM, peek: teamPeek, to: (entry) => `/entries/${entry.id}` } },
  },
  {
    id: "champion",
    header: "Champion",
    accessorFn: (entry) => entry.champion?.name,
    enableSorting: false,
    meta: { type: { kind: "team", outcome: (entry) => entry.champion?.outcome ?? null, seed: (entry) => entry.champion?.seed ?? null } },
  },
  { id: "total", header: "Pts", enableSorting: false, meta: { type: { kind: "figure", text: (entry) => entry.totalText } } },
  { accessorKey: "max", header: "Max", enableSorting: false, meta: { type: { kind: "number" } } },
];

function Leaderboard() {
  return (
    <DataGrid
      columns={LEADERBOARD}
      data={ENTRIES}
      emptyMessage="No entries."
      getRowId={(entry) => entry.id}
      headerTone="scoreboard"
      rowActions={(entry) => <RowActionsMenu actions={[actionOf.goes({ label: "View bracket", to: `/entries/${entry.id}` })]} label={`Actions for ${entry.name}`} />}
      rowNoun="page.shared.gridRowEntry"
      showColumnFilters={false}
    />
  );
}

const meta = {
  title: "Tables/DataGrid column kinds",
  component: Leaderboard,
  parameters: {
    inventory: [
      {
        piece: { DataGridCell },
        kind: "primitive",
        job: "One DataGrid cell's content: the column's own drawing where it has one, else the fact its kind makes of the row. A row that opens a page has its link on its first cell.",
        useWhen: "Never on a page: DataGrid places it. A page names each column's kind and DataGrid draws the cell.",
        notWhen: [
          { when: "a page wants a cell of a kind", use: { DataGrid } },
        ],
        builtFrom: [{ FactValue }, { LinkButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof Leaderboard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `name` with the line under it, and `status`: each named by its column, which draws nothing. */
export const NameWithDetailAndStatus: Story = {
  render: () => (
    <DataGrid
      columns={[
        { accessorKey: "name", header: "Contest", meta: { type: { kind: "name", detail: (pool) => ({ kind: "text", text: pool.event }), to: (pool) => `/contests/${pool.id}` } } },
        { accessorKey: "status", header: "Status", meta: { type: { kind: "status", enumName: "ContestStatus", order: ContestStatusOrder } } },
      ] satisfies ColumnDef<Pool>[]}
      data={POOLS}
      emptyMessage="No contests."
      getRowId={(pool) => pool.id}
      rowNoun="page.shared.gridRowContest"
    />
  ),
};

/** `text` with a labelled date under it, in a column that folds under the name on a phone: drag the page narrow to see it move. */
export const TextWithDetailFoldingUnderTheName: Story = {
  render: () => (
    <DataGrid
      columns={[
        { accessorKey: "name", header: "Contest", meta: { type: { kind: "name" } } },
        {
          accessorKey: "event",
          header: "Event",
          meta: { screen: "foldsUnderName", type: { kind: "text", detail: () => ({ kind: "labelledDate", label: "Entries close", value: "2027-04-08T12:35:00.000Z" }) } },
        },
      ] satisfies ColumnDef<Pool>[]}
      data={POOLS}
      emptyMessage="No contests."
      getRowId={(pool) => pool.id}
      rowNoun="page.shared.gridRowContest"
    />
  ),
};

/** The same grid at phone width. */
export const FoldedUnderTheNameOnAPhone: Story = {
  ...TextWithDetailFoldingUnderTheName,
  globals: { viewport: { value: "phone", isRotated: false } },
};

/** A `name` that carries its row's link: the grid's `getRowLink` opens the page, so the column gives no `to`. */
export const NameInARowThatOpens: Story = {
  render: () => (
    <DataGrid
      columns={[{ accessorKey: "name", header: "Contest", meta: { type: { kind: "name", detail: (pool) => ({ kind: "text", text: pool.event }) } } }] satisfies ColumnDef<Pool>[]}
      data={POOLS}
      emptyMessage="No contests."
      getRowId={(pool) => pool.id}
      getRowLink={(pool) => `/contests/${pool.id}`}
      rowNoun="page.shared.gridRowContest"
    />
  ),
};

type Standing = { id: string; name: string; wins: number; played: number };

const STANDINGS: Standing[] = [
  { id: "crushers", name: "Casey Crushers", wins: 3, played: 12 },
  { id: "bandits", name: "Birdie Bandits", wins: 1, played: 12 },
  { id: "riders", name: "Rough Riders", wins: 0, played: 0 },
];

/** `count`: each number opens the contests it counts, filled while the address is its own (press one); a 0 opens nothing. */
export const CountsThatOpenWhatTheyCount: Story = {
  render: () => (
    <DataGrid
      columns={[
        { accessorKey: "name", header: "Team", meta: { pinned: "start", type: { kind: "name" } } },
        { accessorKey: "wins", header: "1st", meta: { type: { kind: "count", label: (team) => `Show the contests ${team.name} finished 1st in`, to: (team) => `/championship?squad=${team.id}&place=1` } } },
        { accessorKey: "played", header: "Played", meta: { type: { kind: "count", label: (team) => `Show the contests ${team.name} played`, to: (team) => `/championship?squad=${team.id}` } } },
      ] satisfies ColumnDef<Standing>[]}
      data={STANDINGS}
      emptyMessage="No teams."
      getRowId={(team) => team.id}
      headerTone="scoreboard"
      rowNoun="page.shared.gridRowTeam"
      showColumnFilters={false}
    />
  ),
};

/** The same counts at phone width, each with a 44px reach. */
export const CountsOnAPhone: Story = { ...CountsThatOpenWhatTheyCount, globals: { viewport: { value: "phone", isRotated: false } } };

/** `movement`: how far each team moved, its words said to a screen reader; the column offers no sort. */
export const MovementColumn: Story = {
  render: () => (
    <DataGrid
      columns={[
        { accessorKey: "movement", header: "Move", meta: { type: { kind: "movement" } } },
        { accessorKey: "name", header: "Team", meta: { type: { kind: "name" } } },
      ] satisfies ColumnDef<{ id: string; name: string; movement: number | null }>[]}
      data={[
        { id: "crushers", name: "Casey Crushers", movement: 2 },
        { id: "bandits", name: "Birdie Bandits", movement: -1 },
        { id: "riders", name: "Rough Riders", movement: 0 },
        { id: "aces", name: "Aces", movement: null },
      ]}
      emptyMessage="No teams."
      getRowId={(team) => team.id}
      rowNoun="page.shared.gridRowTeam"
      showColumnFilters={false}
    />
  ),
};

/** A leaderboard: `figure` for the place and total the API writes, `team` for each entry's champion (won, undecided, out with no seed, not picked), and the viewer's own entry marked. */
export const LeaderboardColumns: Story = {};

/** Leaderboard at phone width: the pinned name keeps to one line while the rest scroll under it. */
export const LeaderboardAtPhoneWidth: Story = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

/** A plain `enum` column: the column's own words for the value, never the API's code, and a dash for a row with none. */
export const EnumInWords: StoryObj = {
  render: () => (
    <DataGrid
      columns={[
        { accessorKey: "name", header: "League", meta: { type: { kind: "name" } } },
        { accessorKey: "plan", header: "Plan", meta: { type: { kind: "enum", order: LeaguePlanOrder, label: (plan) => enumLabel("LeaguePlan", plan as LeaguePlan) } } },
      ] satisfies ColumnDef<{ id: string; name: string; plan: LeaguePlan | null }>[]}
      data={[{ id: "1", name: "Big Dawgs", plan: LeaguePlan.PRO }, { id: "2", name: "Birdie Bandits", plan: null }]}
      emptyMessage="No leagues."
      getRowId={({ id }) => id}
      rowNoun="page.shared.gridRowLeague"
    />
  ),
};

type SentInvite = { id: string; email: string; status: InvitationState; sentBy: string; sentAt: string; expires: string };

const SENT_INVITES: SentInvite[] = [
  { id: "1", email: "jordan.whitfield@example.com", status: InvitationState.PENDING, sentBy: "Sam Rivera", sentAt: "2027-01-01T17:00:00.000Z", expires: "2027-01-31T17:00:00.000Z" },
  { id: "2", email: "casey@example.com", status: InvitationState.EXPIRED, sentBy: "Al Oh", sentAt: "2026-11-09T17:00:00.000Z", expires: "2026-12-09T17:00:00.000Z" },
];

const SENT_INVITE_COLUMNS: ColumnDef<SentInvite>[] = [
  { accessorKey: "email", header: "Invited", meta: { type: { kind: "name" } } },
  { accessorKey: "status", header: "Status", meta: { type: { kind: "status", enumName: "InvitationState" } } },
  { accessorKey: "sentBy", header: "Sent by", meta: { type: { kind: "text", detail: ({ sentAt }) => ({ kind: "date", value: sentAt }) } } },
  { accessorKey: "expires", header: "Expires", meta: { type: { kind: "date", direction: "future" } } },
];

/** A date in the line under a text, at phone width: the date stays on one line, and the words around it wrap. */
export const DateUnderATextOnAPhone: Story = {
  render: () => (
    <DataGrid
      columns={SENT_INVITE_COLUMNS}
      data={SENT_INVITES}
      emptyMessage="No invites."
      getRowId={(invite) => invite.id}
      rowActions={(invite) => <RowActionsMenu actions={[actionOf.goes({ label: "Open", to: `/invites/${invite.id}` })]} label={`Actions for ${invite.email}`} />}
      rowNoun="page.shared.gridRowInvite"
      showColumnFilters={false}
    />
  ),
  globals: { viewport: { value: "phone", isRotated: false } },
};
