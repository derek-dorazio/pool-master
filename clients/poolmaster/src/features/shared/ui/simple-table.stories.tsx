import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { SimpleTable, TableBody, TableCell, TableCheckCell, TableGroupRow, TableHead, TableHeaderCell, TableRow } from "./simple-table";
import { Board } from "./board-cell";
import { DataGrid } from "./data-grid";
import { FactList } from "./fact-list";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const ROWS = [
  { place: 1, name: "Weekend Warriors 2", points: "-14" },
  { place: 2, name: "Fore Play", points: "-12" },
  { place: 3, name: "Bogey Men", points: "-9" },
];

function TopSquads(props: { density?: "default" | "compact"; surface?: "default" | "inverse" }) {
  return (
    <SimpleTable {...props}>
      <TableHead>
        <TableRow>
          <TableHeaderCell numeric>Place</TableHeaderCell>
          <TableHeaderCell>Entry</TableHeaderCell>
          <TableHeaderCell numeric>Score</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {ROWS.map((row) => (
          <TableRow isHighlighted={row.place === 2} key={row.place}>
            <TableCell numeric>{row.place}</TableCell>
            <TableCell>{row.name}</TableCell>
            <TableCell numeric>{row.points}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  );
}

const meta = {
  title: "Tables/SimpleTable",
  component: TopSquads,
  parameters: {
    inventory: [
      {
        piece: { SimpleTable },
        kind: "primitive",
        job: "A small table with no search, sort or paging, built from TableHead, TableBody, TableRow, TableHeaderCell and TableCell. A first column that stays while the others scroll, one tinted column, the live column (`isLive`), a name beside a few even figures (`columns=\"labelThenEven\"`), a short note under a value, TableCheckCell for a yes or no, a phone row tall enough to press what is in it, and TableGroupRow for a group heading that folds and shows its figures.",
        useWhen: "A top five, a plan comparison whose row names must stay readable on a phone, a short fixed set of rows with columns.",
        notWhen: [
          { when: "it needs search, sort or filters, or can grow", use: { DataGrid } },
          { when: "it is labels beside values", use: { FactList } },
          { when: "it is a board of small cells", use: { Board } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof TopSquads>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A small table; `isHighlighted` marks the viewer's row. */
export const Default: Story = {};
export const Compact: Story = { args: { density: "compact" } };
/** A group that folds and says its own status: a season's phases. */
export const GroupStatus: Story = {
  render: () => (
    <SimpleTable>
      <TableBody>
        <TableGroupRow colSpan={2} isOpen={false} label="Preseason" onToggle={() => undefined} status={{ enum: "SeasonCompetitionStatus", value: "COMPLETED" }} />
        <TableGroupRow colSpan={2} label="Regular season" onToggle={() => undefined} status={{ enum: "SeasonCompetitionStatus", value: "IN_PROGRESS" }} />
        <TableRow><TableCell>Sep 10 to Sep 14</TableCell><TableCell>Week 1</TableCell></TableRow>
      </TableBody>
    </SimpleTable>
  ),
};
export const Inverse: Story = {
  args: { surface: "inverse" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};

const COLUMNS = ["Bronze", "Silver", "Gold", "Diamond"];
const CHECKS = [
  { name: "Live scores", included: [true, true, true, true] },
  { name: "A name long enough to wrap", included: [false, true, true, true] },
  { name: "Record book", included: [false, false, true, true] },
];

function Comparison({ highlighted, isFolded = false }: { highlighted?: string; isFolded?: boolean }) {
  const [isOpen, setIsOpen] = useState(!isFolded);
  return (
    <SimpleTable firstColumn="stays">
      <TableHead>
        <tr>
          <TableHeaderCell>Feature</TableHeaderCell>
          {COLUMNS.map((column) => <TableHeaderCell align="center" isHighlighted={column === highlighted} key={column}>{column}</TableHeaderCell>)}
        </tr>
      </TableHead>
      <TableBody>
        <TableGroupRow colSpan={COLUMNS.length + 1} label="Limits" />
        <TableRow>
          <TableHeaderCell scope="row">Entries</TableHeaderCell>
          <TableCell align="center" note={{ text: "You use 34", tone: "danger" }} numeric>20</TableCell>
          {["50", "100", "500"].map((limit, index) => <TableCell align="center" isHighlighted={COLUMNS[index + 1] === highlighted} key={limit} numeric>{limit}</TableCell>)}
        </TableRow>
      </TableBody>
      <TableBody>
        <TableGroupRow colSpan={COLUMNS.length + 1} isOpen={isOpen} label="Extras" onToggle={() => setIsOpen(!isOpen)} summary={isOpen ? undefined : ["1 of 3", "2 of 3", "3 of 3", "3 of 3"]} />
        {isOpen ? CHECKS.map((row) => (
          <TableRow key={row.name}>
            <TableHeaderCell scope="row">{row.name}</TableHeaderCell>
            {COLUMNS.map((column, index) => <TableCheckCell included={row.included[index]} isHighlighted={column === highlighted} key={column} />)}
          </TableRow>
        )) : null}
      </TableBody>
    </SimpleTable>
  );
}

/** Narrower than its columns and scrolled: the row names stay, with a hairline where the rest passes under. */
export const FirstColumnStays: Story = {
  render: () => <div className="w-64 bg-card"><Comparison highlighted="Silver" /></div>,
  play: ({ canvasElement }) => {
    canvasElement.querySelector("table")?.parentElement?.scrollTo({ left: 60 });
  },
};
/** The one column that is the reader's own, or the one recommended. */
export const HighlightedColumn: Story = { render: () => <div className="bg-card"><Comparison highlighted="Gold" /></div> };
/** `TableCheckCell`: a tick or a dash, each with its words for a screen reader. */
export const TickOrDash: Story = { render: () => <div className="bg-card"><Comparison /></div> };
/** A folded group shows one figure per column. */
export const FoldedGroupWithSummary: Story = { render: () => <div className="bg-card"><Comparison highlighted="Gold" isFolded /></div> };

const SCORE = [{ team: "Kansas City Chiefs", points: ["7", "7", "3", "–"], total: "17" }, { team: "Eagles", points: ["3", "7", "0", "–"], total: "10" }];

const scoreByPeriod = (lines: typeof SCORE) => (
  <div className="max-w-md bg-card">
    <SimpleTable columns="labelThenEven" density="compact">
      <TableHead>
        <tr>
          <TableHeaderCell>Team</TableHeaderCell>
          {["1", "2", "3", "4"].map((period) => <TableHeaderCell isLive={period === "3"} key={period} numeric>{period}</TableHeaderCell>)}
          <TableHeaderCell numeric>Total</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {lines.map((line) => (
          <TableRow key={line.team}>
            <TableHeaderCell scope="row">{line.team}</TableHeaderCell>
            {line.points.map((points, index) => <TableCell isLive={index === 2} key={index} numeric>{points}</TableCell>)}
            <TableCell numeric>{line.total}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  </div>
);

/** `columns="labelThenEven"` with `isLive`: the name wraps in its own share and the period being played is tinted. */
export const ScoreByPeriod: Story = { render: () => scoreByPeriod(SCORE) };

/** A name that is one long word, on a phone: it breaks inside its own column, so the figures stay in view. */
export const LongWordOnAPhone: Story = {
  render: () => scoreByPeriod([{ team: "Llanfairpwllgwyngyllgogerych", points: ["1", "0", "2", "–"], total: "3" }, { team: "Wolverhampton", points: ["0", "1", "0", "–"], total: "1" }]),
  globals: { viewport: { value: "phone", isRotated: false } },
};
