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
  PicksSavedLine,
  Row,
  SectionCard,
  Select,
  TabbedCard,
  Text,
} from '@/features/shared/ui';
import { ApiError, extractErrorMessage, isRefusal } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { SquaresBoard, SquaresScoreTable, SquaresWinners } from './components';
import { claimBoxWrite, clearBoxWrite, useSquaresBoardQuery } from './use-squares-board';
import { useContestLeagueCode } from './use-contest-league';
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
  // A later read that goes wrong keeps the board already here; one the API refuses takes it away.
  if (!boardQuery.data || isRefusal(boardQuery.error)) {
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
  const isOver = board.contestStatus === ContestStatus.COMPLETED || board.game.isFinal;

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
              content: <SquaresScoreTable board={board} />,
            },
            {
              label: displayString('page.contests.squaresWinners'),
              value: 'winners',
              testId: 'squares-tab-winners',
              content: <SquaresWinners board={board} leagueCode={leagueCode} leagueId={contest.leagueId} myEntryIds={myEntryIds} />,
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

        {canManage && board.claimsOpen && board.entries.length > 0 ? (
          <Row>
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
          </Row>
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
