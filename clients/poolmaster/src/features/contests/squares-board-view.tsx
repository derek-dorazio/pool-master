import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import type { ContestDetailDto, SquaresBoardResponse } from '@/lib/api';
import {
  Button,
  FilterPicker,
  PicksSavedLine,
  QueryState,
  SectionCard,
  Stack,
  Text,
  useListView,
  type ListViews,
} from '@/features/shared/ui';
import { SquaresBoard, SquaresScoreTable, SquaresWinners } from './components';
import { claimBoxWrite, clearBoxWrite, drawSquaresNumbersWrite, useSquaresBoardQuery } from './use-squares-board';
import { useContestLeagueCode } from './use-contest-league';
import { useLandOnEntry } from './use-linked-entry';

const SCORE_VIEW = { label: displayString('page.contests.squaresScore'), testId: 'squares-tab-score', value: 'score' } as const;
const WINNERS_VIEW = { label: displayString('page.contests.squaresWinners'), testId: 'squares-tab-winners', value: 'winners' } as const;
const VIEWS_OF_THE_GAME = { label: displayString('page.contests.squaresScoreAndWinners'), param: 'squares' } as const;

/** The score and the winners of a drawn board: the score leads while the game is played, the winners once it is over. */
const SCORE_FIRST: ListViews = { ...VIEWS_OF_THE_GAME, choices: [SCORE_VIEW, WINNERS_VIEW] };
const WINNERS_FIRST: ListViews = { ...VIEWS_OF_THE_GAME, choices: [WINNERS_VIEW, SCORE_VIEW] };

type SquaresBoardViewProps = {
  /** Whether the viewer is a commissioner of the league (or a root admin). */
  canManage: boolean;
  contest: ContestDetailDto;
  /**
   * The entry a link names (`?entry=`, #1762): once the board holds it, its boxes are shaded as
   * the viewer's own are and the page scrolls to the board, once. An id the board doesn't hold is ignored.
   */
  linkedEntryId?: string | null;
  /** The viewer's own entries in the contest: one, or none before they enter. */
  myEntryIds: readonly string[];
};

/**
 * A squares contest's board (#711, design §4.2): the score and winners of each quarter above the
 * grid, then the grid. While claiming is open, a member taps an empty box to claim it for their
 * entry and their own box to clear it; a commissioner chooses which entry they claim for, may
 * clear any box, and draws the numbers. Every write answers with the whole board, which replaces
 * the view.
 */
export function SquaresBoardView(props: SquaresBoardViewProps) {
  const boardQuery = useSquaresBoardQuery(props.contest);

  return (
    <QueryState
      error={displayString('page.contests.squaresLoadFailed')}
      loading={displayString('page.contests.squaresLoading')}
      query={boardQuery}
      size="tile"
      testId="squares-board"
    >
      {(board) => <SquaresSections {...props} board={board} />}
    </QueryState>
  );
}

/** The board's two sections, once it is read. */
function SquaresSections({ board, canManage, contest, linkedEntryId = null, myEntryIds }: SquaresBoardViewProps & { board: SquaresBoardResponse }) {
  const contestId = contest.id;
  // The entry a commissioner claims for; null is the entry on screen, else their own, else the first entry.
  const [claimForEntryId, setClaimForEntryId] = useState<string | null>(null);
  const landOn = useLandOnEntry();
  const shownLinkedEntryId = board.entries.some((entry) => entry.contestEntryId === linkedEntryId) ? linkedEntryId : null;
  landOn(shownLinkedEntryId);
  const myEntryId = myEntryIds.at(0) ?? null;
  // A commissioner claims for the entry a link names (?entry=) until they choose another.
  const claimingEntryId = canManage
    ? claimForEntryId
      ?? shownLinkedEntryId
      ?? myEntryId
      ?? board.entries.at(0)?.contestEntryId
      ?? null
    : myEntryId;
  const canChooseEntry = canManage && board.claimsOpen && claimingEntryId !== null;
  const canDraw = canManage && board.drawOpen;

  return (
    <Stack testId="squares-board">
      {board.digits ? <ScoreAndWinners board={board} contest={contest} myEntryIds={myEntryIds} /> : null}

      <SectionCard
        headingLevel={3}
        padded
        testId="squares-grid-section"
        help={board.claimsOpen
          ? displayString('page.contests.squaresClaimHelp')
          : displayString('page.contests.squaresBoardHelp')}
        title={board.claimsOpen ? displayString('page.contests.squaresClaimYourBoxes') : displayString('page.contests.squaresTheBoard')}
        trailing={board.claimsOpen || canDraw ? (
          <>
            {canChooseEntry ? (
              <FilterPicker
                label={displayString('page.contests.squaresClaimFor')}
                onChange={setClaimForEntryId}
                options={board.entries.map((entry) => ({ label: entry.entryName, value: entry.contestEntryId }))}
                testId="squares-claim-for"
                value={claimingEntryId}
              />
            ) : null}
            {board.claimsOpen ? <PicksSavedLine testId="squares-boxes-saved" write={claimBoxWrite} /> : null}
            {canDraw ? (
              <Button
                action={{ write: drawSquaresNumbersWrite, request: { path: { contestId } } }}
                data-action="draw-numbers"
                data-testid="squares-draw"
                size="sm"
              >
                {displayString('page.contests.squaresDrawNumbers')}
              </Button>
            ) : null}
          </>
        ) : undefined}
      >
        {board.claimsOpen && claimingEntryId === null ? (
          <Text as="p" data-testid="squares-claim-help" variant="meta">{displayString('page.contests.squaresEnterToClaim')}</Text>
        ) : null}

        <SquaresBoard
          board={board}
          claim={claimingEntryId === null ? undefined : {
            entryId: claimingEntryId,
            write: claimBoxWrite,
            request: (rowIndex, columnIndex) => ({ path: { contestId, rowIndex, columnIndex }, body: { contestEntryId: claimingEntryId } }),
          }}
          clear={{
            boxes: canManage ? 'any' : 'own',
            write: clearBoxWrite,
            request: (rowIndex, columnIndex) => ({ path: { contestId, rowIndex, columnIndex } }),
          }}
          linkedEntryId={shownLinkedEntryId}
          myEntryIds={myEntryIds}
        />
      </SectionCard>
    </Stack>
  );
}

/** A drawn board's score and winners, one section with a switch between the two (#1758). */
function ScoreAndWinners({ board, contest, myEntryIds }: {
  board: SquaresBoardResponse;
  contest: Pick<ContestDetailDto, 'leagueId'>;
  myEntryIds: readonly string[];
}) {
  const leagueCode = useContestLeagueCode();
  const views = board.game.isFinal ? WINNERS_FIRST : SCORE_FIRST;
  const shown = useListView(views);

  return (
    <SectionCard
      headingLevel={3}
      padded
      testId="squares-tabs"
      title={displayString('page.contests.squaresScoreAndWinners')}
      views={views}
    >
      {shown === WINNERS_VIEW.value
        ? <SquaresWinners board={board} leagueCode={leagueCode} leagueId={contest.leagueId} myEntryIds={myEntryIds} />
        : <SquaresScoreTable board={board} />}
    </SectionCard>
  );
}
