import { displayString } from '@poolmaster/contract/display-strings';
import type { SquaresBoardResponse, SquaresBoxDto } from '@/lib/api';
import type { ApiSaveOnPress } from '@/lib/api-writes';
import { Board, BoardCell, formatEntryInitials, PickChoiceSet, type BoardLine } from '@/features/shared/ui';
import { boxesByPlace, squaresBoxKey, squaresMomentTag, squaresPositions, winningPeriodsByPlace } from './squares-board-data';
import type { ClaimBoxRequest, ClearBoxRequest } from './use-squares-board';

/** What the board draws from the board read. */
export type SquaresBoardData = Pick<
  SquaresBoardResponse,
  'rowTeamName' | 'boxes' | 'gridSize' | 'digits' | 'entries' | 'liveBox' | 'columnTeamName' | 'periods' | 'winners'
>;

/** What a press on a box sends: the write, and its request for the box at a place. */
type BoxWrite<TRequest> = {
  write: ApiSaveOnPress<SquaresBoardResponse, TRequest>;
  request: (rowIndex: number, columnIndex: number) => TRequest;
};

/** A box's spoken name: its place, its holder, its numbers and what it won, and what a press on it does. */
function spokenName(box: SquaresBoxDto | null, place: string, facts: readonly string[], tap: 'clear' | 'claim' | null): string {
  const held = box === null ? displayString('page.contests.gridBoxEmpty', { place }) : displayString('page.contests.gridBoxHeld', { place, entry: box.entryName });
  const label = [held, ...facts].join(', ');
  if (tap === null) return label;
  return tap === 'clear' ? displayString('page.contests.gridTapClear', { label }) : displayString('page.contests.gridTapClaim', { label });
}

/**
 * A squares contest's board (#711, #1758, #4295): side 2's team across the top and side 1's down
 * the side in navy bands, their digits beside the boxes ("?" until drawn). A claimed box shows its
 * entry's initials, so the whole board fits a phone. The viewer's own boxes, and those of an entry
 * a link names, are shaded and outlined blue; winning boxes are gold with the period they won on a
 * tag ("Q1/F" for a box that won Q1 and the final); and while a period is played its score's row
 * and column are tinted and the box winning it now is outlined green with a Now tag.
 *
 * Give it the board as the API sends it. A box is one of three things. Given `claim`, an empty box
 * is claimed by a press; given `clear`, a held one is given back (the viewer's own, or any with
 * `boxes: 'any'`); each press saves itself, and a refusal names the box. Any other held box opens
 * its holder's name and the box's numbers, and any other empty one is only looked at. Leave out
 * `claim` or `clear` when the API says it would be refused.
 *
 * Use it for: a squares contest's board, to claim boxes and to follow them live or settled, and
 * the same board read-only on an entry's page.
 *
 * Do not use it for: any other grid of records (`DataGrid`, `SimpleTable`); the list of who won
 * each period (`SquaresWinners`); another board game, which is a new piece on the shared `Board`
 * and `BoardCell`, raised for review first.
 */
export function SquaresBoard({ board, claim, clear, linkedEntryId = null, myEntryIds, testId = 'squares' }: {
  board: SquaresBoardData;
  /** Given when the entry claimed for can take another box (its `claimRefusal` is null). */
  claim?: BoxWrite<ClaimBoxRequest>;
  /** Given while claiming is open. `boxes` is `any` for a commissioner, who may clear anyone's. */
  clear?: BoxWrite<ClearBoxRequest> & { boxes: 'own' | 'any' };
  /** The entry a link names (`?entry=`), whose boxes look as the viewer's own do. */
  linkedEntryId?: string | null;
  myEntryIds: readonly string[];
  testId?: string;
}) {
  const boxes = boxesByPlace(board.boxes);
  const winningPeriods = winningPeriodsByPlace(board.winners);
  const { digits, liveBox } = board;
  // From every entry of the contest, not only those holding a box, so a code never changes as others claim.
  const initials = formatEntryInitials(board.entries.map((entry) => ({ id: entry.contestEntryId, name: entry.entryName })));
  const columnTeam = board.columnTeamName ?? displayString('page.contests.gridHomeTeam');
  const rowTeam = board.rowTeamName ?? displayString('page.contests.gridAwayTeam');
  const caption = displayString('page.contests.gridCaption', { away: rowTeam, home: columnTeam });

  const lines = (side: 'row' | 'column'): BoardLine[] => squaresPositions(board.gridSize).map((index) => ({
    value: digits ? String(digits[`${side}Digits`][index]) : '?',
    isLive: liveBox?.[`${side}Index`] === index,
    testId: `${testId}-${side}-digit-${index}`,
  }));

  const renderBox = (rowIndex: number, columnIndex: number) => {
    const key = squaresBoxKey(rowIndex, columnIndex);
    const box = boxes.get(key) ?? null;
    const isMine = box !== null && myEntryIds.includes(box.contestEntryId);
    const won = winningPeriods.get(key) ?? [];
    const isNow = liveBox?.rowIndex === rowIndex && liveBox.columnIndex === columnIndex;
    // The box's numbers once drawn: "Chiefs 7 · Eagles 3", the row side first.
    const numbers = digits ? `${rowTeam} ${digits.rowDigits[rowIndex]} · ${columnTeam} ${digits.columnDigits[columnIndex]}` : null;
    const tags = won.map((periodNumber) => squaresMomentTag(periodNumber, board.periods));
    const place = displayString('page.contests.gridPlace', { row: rowIndex + 1, column: columnIndex + 1 });
    const facts = [
      ...(numbers === null ? [] : [numbers]),
      ...(tags.length > 0 ? [displayString('page.contests.gridWonPeriods', { periods: tags.join(', ') })] : []),
      ...(isNow ? [displayString('page.contests.gridWinningNow')] : []),
    ];
    const look = {
      code: box ? initials.get(box.contestEntryId) ?? '' : '',
      columnIndex,
      state: {
        isEmpty: box === null,
        isMine,
        isLinked: box !== null && box.contestEntryId === linkedEntryId,
        isWon: won.length > 0,
        isNow,
        isOnLiveLine: liveBox !== null && (liveBox.rowIndex === rowIndex || liveBox.columnIndex === columnIndex),
      },
      tag: tags.length > 0
        // Two or more tags take Final's short form ("Q1/F"), so the tag stays inside its box on a phone.
        ? { label: won.map((periodNumber) => squaresMomentTag(periodNumber, board.periods, won.length > 1 ? 'short' : 'name')).join('/'), tone: 'won' as const }
        : isNow ? { label: displayString('page.contests.gridNow'), tone: 'now' as const } : undefined,
      testId: `${testId}-box-${rowIndex}-${columnIndex}`,
    };

    if (box === null) {
      return claim === undefined
        ? <BoardCell {...look} name={spokenName(box, place, facts, null)} />
        : <BoardCell {...look} name={spokenName(box, place, facts, 'claim')} pick={{ write: claim.write, request: claim.request(rowIndex, columnIndex), label: place }} />;
    }
    if (clear !== undefined && (isMine || clear.boxes === 'any')) {
      return <BoardCell {...look} name={spokenName(box, place, facts, 'clear')} pick={{ write: clear.write, request: clear.request(rowIndex, columnIndex), label: place }} />;
    }
    return (
      <BoardCell
        {...look}
        name={spokenName(box, place, facts, null)}
        peek={{
          title: box.entryName,
          facts: [
            ...(numbers === null ? [] : [{ label: displayString('page.contests.gridNumbers'), value: numbers }]),
            ...(tags.length > 0 ? [{ label: displayString('page.contests.winnersWon'), value: tags.join('/') }] : []),
            ...(isNow ? [{ label: displayString('page.contests.gridNow'), value: displayString('page.contests.gridWinningPeriod') }] : []),
          ],
        }}
      />
    );
  };

  const grid = (
    <Board
      caption={caption}
      columns={lines('column')}
      renderCell={renderBox}
      rows={lines('row')}
      sideBand={{ name: rowTeam, testId: `${testId}-away-team` }}
      topBand={{ name: columnTeam, testId: `${testId}-home-team` }}
    />
  );
  return (
    // A linked entry is shown by its boxes, so landing on it scrolls to the board.
    <div data-entry-id={linkedEntryId ?? undefined} data-testid={`${testId}-grid`}>
      {claim === undefined && clear === undefined ? grid : <PickChoiceSet label={caption} selects="several">{grid}</PickChoiceSet>}
    </div>
  );
}
