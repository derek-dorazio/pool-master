import type { Meta, StoryObj } from "@storybook/react-vite";
import { ContestStatus } from "@poolmaster/contract";
import { PeekCard } from "./details-peek";
import { FactValue, type Fact } from "./fact-kinds";
import { SimpleTable, TableBody, TableCell, TableRow } from "./simple-table";

const FACTS: readonly Fact[] = [
  { kind: "text", text: "Sam Rivera" },
  { kind: "boolean", value: true },
  { kind: "date", value: "2027-03-05" },
  { kind: "datetime", value: "2027-03-05T20:04:00.000Z" },
  { kind: "date", blank: "Never", value: null },
  { kind: "dateRange", value: { start: "2027-03-05", end: null } },
  { kind: "status", enumName: "ContestStatus", value: ContestStatus.ACTIVE },
  { kind: "figure", text: "T2" },
  { kind: "figure", text: null },
  {
    kind: "name",
    detail: "Birdie Bandits",
    isMine: true,
    name: "Chalk All The Way",
    peek: { children: <PeekCard facts={[{ label: "Owner", value: "Sam Rivera" }]} title="Birdie Bandits" />, label: "About Chalk All The Way", testId: "peek" },
    to: "/entries/1",
  },
];

const meta = {
  title: "Content/FactValue",
  component: FactValue,
  args: { fact: FACTS[0] },
} satisfies Meta<typeof FactValue>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every kind a fact can be, by name. */
export const EveryKind: Story = {
  render: () => (
    <SimpleTable>
      <TableBody>
        {FACTS.map((fact) => (
          <TableRow key={JSON.stringify([fact.kind, "text" in fact ? fact.text : "", "blank" in fact])}>
            <TableCell>{fact.kind}</TableCell>
            <TableCell><FactValue fact={fact} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  ),
};
