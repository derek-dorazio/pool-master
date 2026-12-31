import type { Meta, StoryObj } from "@storybook/react-vite";
import { Board, BoardCell, type BoardCellState } from "./board-cell";

const PLAIN: BoardCellState = { isEmpty: false, isMine: false, isLinked: false, isWon: false, isNow: false, isOnLiveLine: false };

type Shown = { label: string; state: BoardCellState; code: string; tag?: { label: string; tone: "won" | "now" } };

/** A row of cells for each state a cell can be in; the last column and row are the ones being played. */
const CELLS: Shown[][] = [
  [
    { label: "Empty", state: { ...PLAIN, isEmpty: true }, code: "" },
    { label: "Held", state: PLAIN, code: "BH" },
    { label: "Yours", state: { ...PLAIN, isMine: true }, code: "S1" },
  ],
  [
    { label: "Won the first quarter", state: { ...PLAIN, isWon: true }, code: "MH", tag: { label: "Q1", tone: "won" } },
    { label: "Yours, won twice", state: { ...PLAIN, isMine: true, isWon: true }, code: "S1", tag: { label: "Q1/F", tone: "won" } },
    { label: "Of the entry a link names", state: { ...PLAIN, isLinked: true }, code: "BA" },
  ],
  [
    { label: "On the live line", state: { ...PLAIN, isOnLiveLine: true }, code: "L2" },
    { label: "On the live line, empty", state: { ...PLAIN, isEmpty: true, isOnLiveLine: true }, code: "" },
    { label: "Winning now", state: { ...PLAIN, isNow: true, isOnLiveLine: true }, code: "MO", tag: { label: "Now", tone: "now" } },
  ],
];

/** Every state a cell shows, on a board of three by three. A held cell opens its holder; an empty one is only looked at. */
function EveryCell() {
  return (
    <Board
      caption="Chiefs rows, Eagles columns"
      columns={["3", "0", "7"].map((value, index) => ({ value, isLive: index === 2, testId: `story-column-${index}` }))}
      renderCell={(rowIndex, columnIndex) => {
        const { label, ...shown } = CELLS[rowIndex][columnIndex];
        const testId = `story-cell-${rowIndex}-${columnIndex}`;
        return shown.state.isEmpty
          ? <BoardCell {...shown} columnIndex={columnIndex} name={label} testId={testId} />
          : <BoardCell {...shown} columnIndex={columnIndex} name={label} peek={{ title: label, facts: [{ label: "Numbers", value: "Chiefs 7 · Eagles 3" }] }} testId={testId} />;
      }}
      rows={["1", "4", "7"].map((value, index) => ({ value, isLive: index === 2, testId: `story-row-${index}` }))}
      sideBand={{ name: "Chiefs", testId: "story-side" }}
      topBand={{ name: "Eagles", testId: "story-top" }}
    />
  );
}

/**
 * A game board as a square grid of small cells, all on screen at once even on a phone: a team's
 * band across the top and down the side, a number beside each row and column, and `BoardCell`s.
 * A cell the viewer claims by a press is a `PickChoice`: see Contests/SquaresBoard.
 */
const meta = {
  title: "Tables/Board",
  component: EveryCell,
  decorators: [(Story) => <div className="max-w-sm p-4"><Story /></div>],
} satisfies Meta<typeof EveryCell>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every cell state a board draws (#1758). Rest on a held cell, or press it, to open its holder. */
export const States: Story = {};
