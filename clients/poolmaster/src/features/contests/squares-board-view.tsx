import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ContestStatus } from '@poolmaster/contract';
import {
  getSquaresBoardQueryKey,
  drawSquaresNumbers,
  type ContestDetailDto,
  type SquaresBoardResponse,
} from '@/lib/api';
import {
  Notice,
  Button,
  ConfirmDialog,
  ErrorState,
  FormField,
  LoadingState,
  MineMarker,
  PicksSavedLine,
  SectionCard,
  Select,
  TabbedCard,
  Text,
} from '@/features/shared/ui';
import { ApiError, errorCodeMessage, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { formatClaimedCount, formatGridTaken, squaresMomentRows, squaresPeriodNames } from './squares-board-data';
import { SquaresScoreTable } from './squares-score-table';
import { SquaresBoard } from './squares-board';
import { claimBoxWrite, clearBoxWrite, useSquaresBoardQuery } from './use-squares-board';
import { useContestLeagueCode } from './use-contest-league';
import { SquaresWinners } from './squares-winners';
import { entryWriteReads } from './use-contest-entries';
import { useLandOnEntry } from './use-linked-entry';

/** The tabs above a drawn board. */
type SquaresTab = 'score' | 'winners';

/**
 * A squares contest's board (#711, design §4.2): the winners of each quarter above the grid, then
 * the grid. While claiming is open, a member taps an empty box to claim it for their entry and
 * their own box to clear it; a commissioner chooses which entry they claim for, may clear any
 * box, and draws the numbers. Every write answers with the whole board, which replaces the view.
 */
export function SquaresBoardView({
  canManage,
  contest,
  linkedEntryId = null,
  myEntryIds,
}: {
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
}) {
  const logger = getLogger().child({ feature: 'squares-board' });
  const queryClient = useQueryClient();
  const contestId = contest.id;
  const boardKey = getSquaresBoardQueryKey({ path: { contestId } });
  const boardQuery = useSquaresBoardQuery(contest);
  const leagueCode = useContestLeagueCode();
  // The entry a commissioner claims for; null is the entry on screen, else their own, else the first entry.
  const [claimForEntryId, setClaimForEntryId] = useState<string | null>(null);
  const [isDrawConfirmOpen, setIsDrawConfirmOpen] = useState(false);
  const landOn = useLandOnEntry();
  // The tab the viewer chose; until they choose, Score while the game is played and Winners once it is over.
  const [chosenTab, setChosenTab] = useState<SquaresTab | null>(null);

  const drawMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await drawSquaresNumbers({ path: { contestId } });
      return response.data;
    },
    onSuccess: (board) => {
      logger.info({ action: 'squares.draw.succeeded', data: { contestId } }, 'Drew the squares numbers');
      queryClient.setQueryData<SquaresBoardResponse>(boardKey, board);
      setIsDrawConfirmOpen(false);
    },
    // The draw submits every entry holding a box.
    invalidates: entryWriteReads(contest),
    onError: (error) => {
      const payload = { action: 'squares.draw.failed', data: { contestId }, err: error };
      if (error instanceof ApiError) logger.warn(payload, 'Drawing the squares numbers was refused');
      else logger.error(payload, 'Drawing the squares numbers failed unexpectedly');
    },
  });

  if (boardQuery.isLoading) {
    return <LoadingState body={displayString('page.contests.squaresLoading')} />;
  }
  // A later read that fails keeps the board already here.
  if (!boardQuery.data) {
    return (
      <ErrorState
        body={displayString('page.contests.squaresLoadFailed')}
        onRetry={() => void boardQuery.refetch()}
        testId="squares-board-error"
      />
    );
  }

  const board = boardQuery.data;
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
  const claimingEntry = board.entries.find((entry) => entry.contestEntryId === claimingEntryId);
  const isOver = board.contestStatus === ContestStatus.COMPLETED || board.game.isFinal;
  const homeTeam = board.columnTeamName ?? displayString('page.contests.squaresHomeTeam');
  const awayTeam = board.rowTeamName ?? displayString('page.contests.squaresAwayTeam');
  // A winning box's entry's team, for the winner's (i) (#1564).
  const squadIdByEntryId = new Map(board.entries.map((entry) => [entry.contestEntryId, entry.squadId]));
  const winnerSquadId = (contestEntryId: string | null) => (contestEntryId === null ? undefined : squadIdByEntryId.get(contestEntryId));
  // Before the draw, a line per entry of the viewer's, and the one a commissioner claims for.
  const lineEntries = board.entries.filter((entry) => myEntryIds.includes(entry.contestEntryId) || (canManage && entry.contestEntryId === claimingEntryId));

  return (
    <div className="space-y-6" data-testid="squares-board">
      {board.digits ? (
        <TabbedCard
          aria-label={displayString('page.contests.squaresScoreAndWinners')}
          onValueChange={(value) => setChosenTab(value === 'winners' ? 'winners' : 'score')}
          tabs={[
            {
              label: displayString('page.contests.squaresScore'),
              value: 'score',
              testId: 'squares-tab-score',
              content: <SquaresScoreTable rowTeamName={awayTeam} columnTeamName={homeTeam} periodNames={squaresPeriodNames(board.periods)} score={board.scoreLines} />,
            },
            {
              label: displayString('page.contests.squaresWinners'),
              value: 'winners',
              testId: 'squares-tab-winners',
              content: (
                <SquaresWinners
                  rowTeamName={awayTeam}
                  columnTeamName={homeTeam}
                  digits={board.digits}
                  leagueCode={leagueCode}
                  leagueId={contest.leagueId}
                  moments={squaresMomentRows(board)}
                  myEntryIds={myEntryIds}
                  squadIdOf={winnerSquadId}
                />
              ),
            },
          ]}
          testId="squares-tabs"
          value={chosenTab ?? (isOver ? 'winners' : 'score')}
        />
      ) : null}

      <SectionCard
        headingLevel={3}
        padded
        testId="squares-grid-section"
        help={board.claimsOpen
          ? displayString('page.contests.squaresClaimHelp')
          : displayString('page.contests.squaresBoardHelp')}
        title={board.claimsOpen ? displayString('page.contests.squaresClaimYourBoxes') : displayString('page.contests.squaresTheBoard')}
        trailing={board.claimsOpen || (board.drawOpen && canManage) ? (
          <>
            {board.claimsOpen ? <PicksSavedLine testId="squares-boxes-saved" write={claimBoxWrite} /> : null}
            {board.drawOpen && canManage ? (
              <Button data-action="draw-numbers" data-testid="squares-draw" onClick={() => setIsDrawConfirmOpen(true)} size="sm">
                {displayString('page.contests.squaresDrawNumbers')}
              </Button>
            ) : null}
          </>
        ) : undefined}
      >
        {board.claimsOpen && claimingEntryId === null ? (
          <Text as="p" data-testid="squares-claim-help" variant="meta">{displayString('page.contests.squaresEnterToClaim')}</Text>
        ) : null}

        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          {canManage && board.claimsOpen && board.entries.length > 0 ? (
            <FormField label={displayString('page.contests.squaresClaimFor')}>
              <Select
                data-testid="squares-claim-for"
                onChange={(event) => setClaimForEntryId(event.target.value)}
                value={claimingEntryId ?? ''}
              >
                {board.entries.map((entry) => (
                  <option key={entry.contestEntryId} value={entry.contestEntryId}>{entry.entryName}</option>
                ))}
              </Select>
            </FormField>
          ) : null}
          <Text data-testid="squares-grid-taken" variant="meta">{formatGridTaken(board.boxes.length, board.gridSize)}</Text>
        </div>

        {board.claimsOpen && lineEntries.length > 0 ? (
          <ul className="space-y-1" data-testid="squares-entry-lines">
            {lineEntries.map((entry) => (
              <li className="flex flex-wrap items-center gap-x-2" data-testid={`squares-entry-line-${entry.contestEntryId}`} key={entry.contestEntryId}>
                <Text variant="strong" weight="semibold">{entry.entryName}</Text>
                {myEntryIds.includes(entry.contestEntryId) ? <MineMarker /> : null}
                <Text data-testid={`squares-entry-line-${entry.contestEntryId}-count`} variant="meta">
                  {formatClaimedCount(entry.boxCount, board.maxSquaresPerEntry)}
                </Text>
              </li>
            ))}
          </ul>
        ) : null}

        {board.claimsOpen && claimingEntry !== undefined && claimingEntry.claimRefusal !== null ? (
          <Text as="p" data-testid="squares-claim-refusal" variant="meta">{errorCodeMessage(claimingEntry.claimRefusal)}</Text>
        ) : null}

        <SquaresBoard
          board={board}
          claim={claimingEntry?.claimRefusal === null ? {
            write: claimBoxWrite,
            request: (rowIndex, columnIndex) => ({ path: { contestId, rowIndex, columnIndex }, body: { contestEntryId: claimingEntry.contestEntryId } }),
          } : undefined}
          clear={board.claimsOpen ? {
            boxes: canManage ? 'any' : 'own',
            write: clearBoxWrite,
            request: (rowIndex, columnIndex) => ({ path: { contestId, rowIndex, columnIndex } }),
          } : undefined}
          linkedEntryId={shownLinkedEntryId}
          myEntryIds={myEntryIds}
        />
      </SectionCard>

      <ConfirmDialog
        confirmLabel={displayString('page.contests.squaresDrawNumbers')}
        confirmTestId="squares-draw-confirm"
        description={displayString('page.contests.squaresDrawDescription')}
        isPending={drawMutation.isPending}
        onCancel={() => {
          if (!drawMutation.isPending) {
            drawMutation.reset();
            setIsDrawConfirmOpen(false);
          }
        }}
        onConfirm={() => void drawMutation.mutateAsync().catch(() => undefined)}
        onOpenChange={(open) => {
          if (!drawMutation.isPending) {
            drawMutation.reset();
            setIsDrawConfirmOpen(open);
          }
        }}
        open={isDrawConfirmOpen}
        pendingLabel={displayString('page.contests.squaresDrawing')}
        testId="squares-draw-dialog"
        title={displayString('page.contests.squaresDrawTitle')}
      >
        {drawMutation.isError ? (
          <Notice data-testid="squares-draw-error" tone="danger">
            {extractErrorMessage(drawMutation.error, { fallback: displayString('page.contests.squaresDrawFailed') })}
          </Notice>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
