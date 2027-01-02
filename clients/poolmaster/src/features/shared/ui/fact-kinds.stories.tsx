import type { StoryObj } from "@storybook/react-vite";
import { ContestStatus, PickOutcome } from "@poolmaster/contract";
import { DataGrid } from "./data-grid";
import { PeekCard } from "./details-peek";
import { FactValue, type Fact } from "./fact-kinds";
import { LinedUpDates } from "./lined-up-dates";
import { SimpleTable, TableBody, TableCell, TableRow } from "./simple-table";
import { TeamLine } from "./team-line";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const FACTS: readonly Fact[] = [
  { kind: "text", text: "Sam Rivera" },
  { kind: "text", detail: { kind: "labelledDate", label: "Entries close", value: "2027-04-08T12:35:00.000Z" }, text: "RBC Heritage" },
  { kind: "text", help: { label: "How Tiered works", learnMore: { label: "How to Play", to: "/how-to-play" }, testId: "fact-help", text: "Pick from each tier of the field." }, text: "Tiered" },
  { kind: "labelledDate", label: "Entries close", value: "2027-04-08T12:35:00.000Z" },
  // Counted from a fixed answer, so the picture never changes: 2 days and 14 hours.
  { kind: "timeUntil", asOf: { answeredAt: "2027-04-05T22:35:00.000Z", receivedAt: Date.now() }, label: "Entries close in", until: "2027-04-08T12:35:30.000Z" },
  { kind: "labelledDate", label: "Member since", shows: "month", value: "2027-01-08T12:35:00.000Z" },
  { kind: "boolean", value: true },
  { kind: "date", value: "2027-03-05" },
  { kind: "datetime", value: "2027-03-05T20:04:00.000Z" },
  { kind: "date", blank: "Never", value: null },
  { kind: "dateRange", value: { start: "2027-03-05", end: null } },
  { kind: "status", enumName: "ContestStatus", value: ContestStatus.ACTIVE },
  { kind: "figure", text: "T2" },
  { kind: "figure", text: null },
  { kind: "movement", places: 2 },
  { kind: "movement", places: -1 },
  { kind: "movement", places: 0 },
  { kind: "team", name: "Gonzaga", outcome: PickOutcome.PENDING, seed: 3 },
  { kind: "team", name: "Duke", outcome: PickOutcome.CORRECT, seed: 1 },
  { kind: "team", name: "Houston", outcome: PickOutcome.BUSTED },
  { kind: "team", name: null },
  { kind: "name", detail: { kind: "text", isProblem: true, text: "Email bounced. Check the address." }, name: "sam@example.com" },
  {
    kind: "name",
    detail: { kind: "text", text: "Birdie Bandits" },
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
  parameters: {
    inventory: [
      {
        piece: { FactValue },
        kind: "primitive",
        job: "Draws one fact by its kind (text, yes or no, date, time left, status, figure, movement, picked team, name): the one place a kind gets its look. The line under a name or a text is muted, or in the danger tone when the API says it is a problem: a sentence that names the problem, never a bare value turned red; a state with a badge is a status. A kind is added here once, never drawn by the piece that shows it.",
        useWhen: "A shared piece takes facts as data and has to draw them, as DataGrid's cells do. A labelledDate shows its day and time; `shows: \"month\"` is only for a date whose day does not matter to the reader, such as how long someone has been a member, never for one they act on or plan by.",
        notWhen: [
          { when: "it is a page, which gives its facts to the shared piece that shows them", use: { DataGrid } },
        ],
        builtFrom: [{ TeamLine }],
      },
    ],
  },
} satisfies GalleryMeta<typeof FactValue>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every kind a fact can be, by name. */
export const EveryKind: Story = {
  render: () => (
    <SimpleTable>
      <TableBody>
        {FACTS.map((fact) => (
          <TableRow key={JSON.stringify([fact.kind, "text" in fact ? fact.text : "", "name" in fact ? fact.name : "", "blank" in fact, "shows" in fact, "places" in fact ? fact.places : ""])}>
            <TableCell>{fact.kind}</TableCell>
            <TableCell><FactValue fact={fact} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  ),
};

/** A date in a line of words, and in a grid, which pads each part so its rows line up. `DataGrid` provides that to its cells; a page has no way to ask for it. */
export const DatesInALineAndInAGrid: Story = {
  render: () => (
    <SimpleTable>
      <TableBody>
        {FACTS.filter((fact) => (fact.kind === "date" || fact.kind === "datetime" || fact.kind === "dateRange") && fact.value !== null).map((fact) => (
          <TableRow key={fact.kind}>
            <TableCell>{fact.kind}</TableCell>
            <TableCell><FactValue fact={fact} /></TableCell>
            <TableCell><LinedUpDates.Provider value><FactValue fact={fact} /></LinedUpDates.Provider></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SimpleTable>
  ),
};
