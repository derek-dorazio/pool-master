import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { answerAfter, gallerySaveOnPress } from "@/test/gallery-sends";
import { Board, BoardCell, type BoardCellState } from "./board-cell";
import { PickChoiceSet } from "./pick-choice";

const PLAIN: BoardCellState = { isEmpty: false, isMine: false, isLinked: false, isWon: false, isNow: false, isOnLiveLine: false };

/** The marks a cell to look at only says of itself, in a state. */
function marksOf(state: Partial<BoardCellState>): string[] {
  const { unmount } = render(<BoardCell code="BH" columnIndex={0} name="Row 1, column 1" state={{ ...PLAIN, ...state }} testId="cell" />);
  const marks = screen.getByTestId("cell").getAttributeNames().filter((name) => name.startsWith("data-") && name !== "data-testid").sort();
  unmount();
  return marks;
}

describe("BoardCell", () => {
  it("marks a cell nobody holds as empty, and a held one not", () => {
    expect(marksOf({ isEmpty: true })).toEqual(["data-empty"]);
    expect(marksOf({})).toEqual([]);
  });

  it("marks the viewer's own cell, and one of the entry a link names, each as itself", () => {
    expect(marksOf({ isMine: true })).toEqual(["data-mine"]);
    expect(marksOf({ isLinked: true })).toEqual(["data-linked"]);
  });

  it("keeps the viewer's mark on a cell of theirs that won, so both are said at once", () => {
    expect(marksOf({ isMine: true, isWon: true })).toEqual(["data-mine", "data-winner"]);
  });

  it("marks the cell winning now, and one on the live line", () => {
    expect(marksOf({ isNow: true })).toEqual(["data-now"]);
    expect(marksOf({ isOnLiveLine: true })).toEqual(["data-live-line"]);
  });

  it("is a picture spoken by its full name when there is nothing to press, its code hidden from screen readers and its tag in the corner", () => {
    render(<BoardCell code="BH" columnIndex={0} name="Row 1, column 1: Big Hitters, won Q1" state={{ ...PLAIN, isWon: true }} tag={{ label: "Q1", tone: "won" }} testId="cell" />);

    const cell = screen.getByRole("img", { name: "Row 1, column 1: Big Hitters, won Q1" });
    expect(cell).toHaveTextContent("BHQ1");
    expect(cell).toHaveAttribute("data-winner", "true");
    expect(cell).not.toHaveAttribute("data-mine");
    expect(screen.getByText("BH")).toHaveAttribute("aria-hidden");
  });

  it("opens the holder's name and the cell's facts on a press when it is given a peek", () => {
    render(<BoardCell code="BH" columnIndex={0} name="Row 1, column 1: Big Hitters" peek={{ title: "Big Hitters", facts: [{ label: "Numbers", value: "Chiefs 7 · Eagles 3" }] }} state={PLAIN} testId="cell" />);
    expect(screen.queryByTestId("cell-card")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Row 1, column 1: Big Hitters" }));

    expect(screen.getByTestId("cell-card")).toHaveTextContent("Big HittersNumbersChiefs 7 · Eagles 3");
  });
});

type Claim = { path: { row: number; column: number } };

/** A two by two board of empty cells, each claimed by a press. */
function renderClaimingBoard(send: (request: Claim) => Promise<string>) {
  const write = gallerySaveOnPress<string, Claim>(send, { action: "test.claim", refused: "Taken." });
  const line = (side: string, isLive: boolean[]) => isLive.map((live, index) => ({ value: String(index + 3), isLive: live, testId: `${side}-${index}` }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PickChoiceSet label="Board" selects="several">
        <Board
          caption="Chiefs rows, Eagles columns"
          columns={line("column", [false, true])}
          renderCell={(row, column) => (
            <BoardCell code="" columnIndex={column} name={`Cell ${row}-${column}. Tap to claim.`} pick={{ write, request: { path: { row, column } }, label: `Cell ${row}-${column}` }} state={{ ...PLAIN, isEmpty: true }} testId={`cell-${row}-${column}`} />
          )}
          rows={line("row", [false, false])}
          sideBand={{ name: "Chiefs", testId: "side" }}
          topBand={{ name: "Eagles", testId: "top" }}
        />
      </PickChoiceSet>
    </QueryClientProvider>,
  );
}

describe("Board", () => {
  it("names a team across the top and one down the side, and puts each number at the head of its row or column, the live one marked", () => {
    renderClaimingBoard(vi.fn());

    const board = screen.getByRole("table", { name: "Chiefs rows, Eagles columns" });
    expect(within(board).getByTestId("top")).toHaveTextContent("Eagles");
    expect(within(board).getByTestId("side")).toHaveTextContent("Chiefs");
    expect(within(board).getAllByRole("rowheader").map((head) => head.textContent)).toEqual(["Chiefs", "3", "4"]);
    expect(screen.getByTestId("column-1")).toHaveAttribute("data-live", "true");
    expect(screen.getByTestId("column-0")).not.toHaveAttribute("data-live");
  });

  it("claims a cell on a press with the request for its own place, a spinner standing in the cell while it saves", async () => {
    const send = vi.fn(answerAfter<Claim, string>(20, () => "saved"));
    renderClaimingBoard(send);
    const cell = screen.getByRole("button", { name: "Cell 1-0. Tap to claim." });

    fireEvent.click(cell);

    expect(await within(cell).findByTestId("pick-choice-busy-spinner")).toBeInTheDocument();
    expect(send.mock.calls.map(([request]) => request)).toEqual([{ path: { row: 1, column: 0 } }]);
    await waitFor(() => expect(within(cell).queryByTestId("pick-choice-busy-spinner")).not.toBeInTheDocument());
  });

  it("moves the keyboard down a column with the down arrow and along a row with the right arrow, claiming nothing", () => {
    const send = vi.fn();
    renderClaimingBoard(send);
    screen.getByTestId("cell-0-1").focus();

    fireEvent.keyDown(screen.getByTestId("cell-0-1"), { key: "ArrowDown" });
    expect(screen.getByTestId("cell-1-1")).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId("cell-1-1"), { key: "ArrowUp" });
    expect(screen.getByTestId("cell-0-1")).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId("cell-0-1"), { key: "ArrowLeft" });
    expect(screen.getByTestId("cell-0-0")).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
  });
});
