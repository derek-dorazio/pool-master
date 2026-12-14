import { displayString } from '@poolmaster/shared/display-strings';
import { formatParticipantCount, type SportNoun } from '@poolmaster/shared/domain';
import { useState } from 'react';
import { runContestDraw } from '@/lib/api';
import { ApiError, extractErrorMessage } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { Notice, Button, ConfirmDialog } from '@/features/shared/ui';
import { entryWriteReads } from './use-contest-entries';
import { leagueContestReads } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';
import { selectionStateReads } from './use-selection-state';

/**
 * "Run draw": the commissioner's one-way deal of a random-draw contest. It deals every entry its
 * golfers, enters them all and closes entries, and there is no undo, so it asks first.
 */
export function RunDrawAction({
  contestId,
  entryCount,
  leagueId,
  noun,
  picksPerEntry,
}: {
  contestId: string;
  entryCount: number;
  leagueId: string;
  /** What the event's sport calls a participant: "golfer", "horse". */
  noun: SportNoun;
  picksPerEntry: number;
}) {
  const logger = getLogger().child({ feature: 'run-draw-action' });
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const runDrawMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await runContestDraw({ path: { contestId } });
      return response.data;
    },
    onMutate: () => {
      logger.debug({ action: 'contest.draw.started', data: { leagueId, contestId } }, 'Running the contest draw');
    },
    onSuccess: () => {
      logger.info({ action: 'contest.draw.succeeded', data: { leagueId, contestId } }, 'Ran the contest draw');
      setIsConfirmOpen(false);
    },
    // The draw submits every entry with its dealt golfers, closes entries and reveals the picks,
    // so every entry's room, the entry list and the standings all change.
    invalidates: [
      ...selectionStateReads(contestId),
      ...entryWriteReads({ id: contestId, leagueId }),
      ...leagueContestReads(leagueId),
      ...managedContestReads(contestId),
    ],
    onError: (error) => {
      const payload = { action: 'contest.draw.failed', data: { leagueId, contestId }, err: error };
      if (error instanceof ApiError) {
        logger.warn(payload, 'The contest draw was rejected');
      } else {
        logger.error(payload, 'The contest draw failed unexpectedly');
      }
    },
  });

  function closeDialog() {
    if (!runDrawMutation.isPending) {
      runDrawMutation.reset();
      setIsConfirmOpen(false);
    }
  }

  return (
    <>
      <Button data-action="run-draw" data-testid="contest-run-draw" onClick={() => setIsConfirmOpen(true)}>
        {displayString('page.contests.drawRun')}
      </Button>
      <ConfirmDialog
        confirmLabel={displayString('page.contests.drawRun')}
        confirmTestId="contest-run-draw-confirm"
        description={displayString('page.contests.drawDescription', { entries: displayString('page.contests.drawEntries', { count: entryCount }), picks: formatParticipantCount(picksPerEntry, noun) })}
        isPending={runDrawMutation.isPending}
        onCancel={closeDialog}
        onConfirm={() => void runDrawMutation.mutateAsync().catch(() => undefined)}
        // Opened by its own button, so the one change the dialog reports is a close (Escape).
        onOpenChange={closeDialog}
        open={isConfirmOpen}
        pendingLabel={displayString('page.contests.drawDrawing')}
        testId="contest-run-draw-dialog"
        title={displayString('page.contests.drawTitle')}
      >
        {runDrawMutation.isError ? (
          <Notice data-testid="contest-run-draw-error" tone="danger">
            {extractErrorMessage(runDrawMutation.error, {
              fallback: displayString('page.contests.drawFailed'),
            })}
          </Notice>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
