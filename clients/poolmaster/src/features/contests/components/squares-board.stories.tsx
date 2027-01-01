import type { StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import type { SquaresBoardResponse, SquaresBoxDto, SquaresWinnerDto } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { writesThatWait } from '@/lib/api-writes';
import { answerAfter, gallerySaveOnPress } from '@/test/gallery-sends';
import { Board, BoardCell } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { DRAWN_DIGITS } from '../test/squares-fixtures';
import type { ClaimBoxRequest, ClearBoxRequest } from '../use-squares-board';
import { SquaresBoard, SquaresScoreTable, SquaresWinners, type SquaresBoardData } from './index';

const NAMES = ['Sharks 1', 'Big Hitters', 'Bay Hawks', 'Mile High', 'Lakers 2', 'Mom'];

/** Most of the board claimed, by six entries in turn; the viewer's is Sharks 1 (e0). */
const BOXES: SquaresBoxDto[] = Array.from({ length: 100 }, (_, index) => index)
  .filter((index) => index % 7 !== 3)
  .map((index) => ({
    rowIndex: Math.floor(index / 10),
    columnIndex: index % 10,
    contestEntryId: `e${index % NAMES.length}`,
    entryName: NAMES[index % NAMES.length] ?? '',
  }));

/** How many of the boxes an entry holds, which the API sends with each entry. */
const boxCountOf = (boxes: readonly SquaresBoxDto[], entryId: string) => boxes.filter((box) => box.contestEntryId === entryId).length;

const winner = (periodNumber: number, homeScore: number, awayScore: number): SquaresWinnerDto => {
  const rowIndex = DRAWN_DIGITS.rowDigits.indexOf(awayScore % 10);
  const columnIndex = DRAWN_DIGITS.columnDigits.indexOf(homeScore % 10);
  const box = BOXES.find((each) => each.rowIndex === rowIndex && each.columnIndex === columnIndex);
  return { periodNumber, isFinal: periodNumber === 4, rowScore: awayScore, columnScore: homeScore, rowIndex, columnIndex, contestEntryId: box?.contestEntryId ?? null, entryName: box?.entryName ?? null };
};

const BEFORE_DRAW: SquaresBoardData = {
  claimsOpen: true,
  maxSquaresPerEntry: 20,
  gridSize: 10,
  rowTeamName: 'Chiefs',
  columnTeamName: 'Eagles',
  boxes: BOXES,
  digits: null,
  entries: NAMES.map((entryName, index) => ({ contestEntryId: `e${index}`, entryName, squadId: `s${index}`, boxCount: boxCountOf(BOXES, `e${index}`), claimRefusal: null, displayPosition: null })),
  liveBox: null,
  periods: { unit: 'QUARTER', count: 4 },
  winners: [],
};

/** The same board once its numbers are drawn, which closes claiming. */
const DRAWN_BOARD: SquaresBoardData = {
  ...BEFORE_DRAW,
  claimsOpen: false,
  digits: DRAWN_DIGITS,
  entries: BEFORE_DRAW.entries.map((entry) => ({ ...entry, claimRefusal: 'SQUARES_CLAIMING_CLOSED' })),
};

type BoxChange = { path: { rowIndex: number; columnIndex: number } };

/** The board with the viewer's entry claiming and clearing, holding what the API would answer. */
function ClaimingBoard({ board, refuses = false }: { board: SquaresBoardData; refuses?: boolean }) {
  const [boxes, setBoxes] = useState(board.boxes);
  const [writes] = useState(() => {
    const send = (change: (held: SquaresBoxDto[], at: BoxChange['path']) => SquaresBoxDto[]) => answerAfter(900, ({ path }: BoxChange) => {
      if (refuses) throw new ApiError({ error: { code: 'SQUARES_BOX_TAKEN', kind: 'CONFLICT', message: 'Taken' } }, 409);
      setBoxes((held) => change(held, path));
      return {} as SquaresBoardResponse; // The story holds the boxes itself; nothing reads the answer.
    });
    const isAt = (box: SquaresBoxDto, at: BoxChange['path']) => box.rowIndex === at.rowIndex && box.columnIndex === at.columnIndex;
    const refused = 'That did not go through.';
    const claim = gallerySaveOnPress<SquaresBoardResponse, ClaimBoxRequest>(send((held, { rowIndex, columnIndex }) => [...held, { rowIndex, columnIndex, contestEntryId: 'e0', entryName: 'Sharks 1' }]), { action: 'gallery.claim', refused });
    const clear = gallerySaveOnPress<SquaresBoardResponse, ClearBoxRequest>(send((held, at) => held.filter((box) => !isAt(box, at))), { action: 'gallery.clear', refused });
    writesThatWait(claim, clear);
    return { claim, clear };
  });
  return (
    <SquaresBoard
      board={{ ...board, boxes, entries: board.entries.map((entry) => ({ ...entry, boxCount: boxCountOf(boxes, entry.contestEntryId) })) }}
      claim={{ entryId: 'e0', write: writes.claim, request: (rowIndex, columnIndex) => ({ path: { contestId: 'contest-1', rowIndex, columnIndex }, body: { contestEntryId: 'e0' } }) }}
      clear={{ boxes: 'own', write: writes.clear, request: (rowIndex, columnIndex) => ({ path: { contestId: 'contest-1', rowIndex, columnIndex } }) }}
      myEntryIds={['e0']}
    />
  );
}

const meta = {
  title: 'Contests/SquaresBoard',
  component: SquaresBoard,
  args: { board: BEFORE_DRAW, myEntryIds: ['e0'] },
  decorators: [(Story) => <div className="max-w-sm"><Story /></div>],
  parameters: {
    inventory: [
      {
        piece: { SquaresBoard },
        kind: 'composite',
        job: "A squares contest's board from the API's answer: says how many boxes are taken and how many the viewer's entries hold, claims a box on a press, gives one back, opens a box's holder, and shows the digits, the winners and the box winning now.",
        useWhen: "A page shows a squares contest's board, to claim boxes or only to read it.",
        notWhen: [
          { when: 'the contest is played on another kind of board', use: { Board } },
          { when: 'who won each period is wanted as a list', use: { SquaresWinners } },
          { when: "the game's score by period is wanted", use: { SquaresScoreTable } },
        ],
        builtFrom: [{ Board }, { BoardCell }],
      },
    ],
  },
} satisfies GalleryMeta<typeof SquaresBoard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing claimed yet: every box is dashed, and a press claims one for the viewer. */
export const Empty: Story = { render: () => <ClaimingBoard board={{ ...BEFORE_DRAW, boxes: [] }} /> };

/** Part claimed, before the draw: "?" digits; a press claims an open box, or gives back the viewer's own. */
export const BeforeDraw: Story = { render: () => <ClaimingBoard board={BEFORE_DRAW} /> };

/** A press that is refused: the box goes back, and the app-level message names it and says why. */
export const Refused: Story = { render: () => <ClaimingBoard board={BEFORE_DRAW} refuses /> };

/** The viewer's entry holds all it may: the board says so, and only its own boxes can be pressed, to give one back. */
export const AtTheLimit: Story = {
  render: () => (
    <ClaimingBoard board={{
      ...BEFORE_DRAW,
      maxSquaresPerEntry: boxCountOf(BOXES, 'e0'),
      entries: BEFORE_DRAW.entries.map((entry) => ({ ...entry, claimRefusal: 'SQUARES_BOX_LIMIT_REACHED' })),
    }} />
  ),
};

/** Read-only before the draw, as for a member who has not entered: every held box opens its holder. */
export const ReadOnly: Story = {};

/** An entry a link names (Big Hitters) is shaded as the viewer's own are. */
export const LinkedEntry: Story = { args: { linkedEntryId: 'e1' } };

/** Drawn, before kickoff: digits along both bands; every box opens its holder's name and numbers. */
export const Drawn: Story = { args: { board: DRAWN_BOARD } };

/** Live in Q3: Q1 and Q2 won (gold, tagged), the score's row and column tinted, the box winning now outlined green. */
export const Live: Story = {
  args: {
    board: {
      ...DRAWN_BOARD,
      // Chiefs 17, Eagles 10 in Q3: the row of 7 and the column of 0.
      liveBox: { periodNumber: 3, rowIndex: 7, columnIndex: 1 },
      winners: [winner(1, 3, 7), winner(2, 10, 14)],
    },
  },
};

/** Final: four winners, one box winning twice (Q1/F). */
export const Final: Story = {
  args: {
    board: {
      ...DRAWN_BOARD,
      winners: [winner(1, 3, 7), winner(2, 10, 14), winner(3, 17, 14), winner(4, 23, 17)],
    },
  },
};
