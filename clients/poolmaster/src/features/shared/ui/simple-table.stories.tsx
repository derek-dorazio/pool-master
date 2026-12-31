import type { StoryObj } from "@storybook/react-vite";
import { SimpleTable, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./simple-table";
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
        job: "A small table with no search, sort or paging, built from TableHead, TableBody, TableRow, TableHeaderCell and TableCell, with TableGroupRow for a group heading that folds.",
        useWhen: "A top five, a plan comparison, a short fixed set of rows with columns.",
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
export const Inverse: Story = {
  args: { surface: "inverse" },
  decorators: [(Story) => <div className="bg-surface-inverse p-4"><Story /></div>],
};
