import { displayString } from '@poolmaster/contract/display-strings';
import { formatParticipantCount, type SportNoun } from '@poolmaster/contract';
import { useState } from 'react';
import { runContestDrawMutation } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { Button, ConfirmDialog } from '@/features/shared/ui';
import { contestEntryWriteReads } from './use-contest-entries';
import { leagueContestReadsOfEveryLeague } from './use-league-contests-query';
import { managedContestReads } from './use-managed-contest-query';
import { selectionStateReads } from './use-selection-state';

const runDrawWrite = apiWrite(runContestDrawMutation, {
  // The draw submits every entry with its dealt picks, closes entries and reveals the picks, so
  // every entry's room, the entry list and the standings all change. The request and the answer
  // name the contest alone, so the lists of every league are named.
  invalidates: (_answer, request) => [
    ...selectionStateReads(request.path.contestId),
    ...contestEntryWriteReads(request.path.contestId),
    ...leagueContestReadsOfEveryLeague(),
    ...managedContestReads(request.path.contestId),
  ],
  saved: () => ({ title: displayString('page.contests.drawToast'), tone: 'success' }),
  log: { feature: 'run-draw-action', action: 'contest.draw' },
});

/**
 * "Run draw": the commissioner's one-way deal of a random-draw contest. It deals every entry its
 * golfers, enters them all and closes entries, and there is no undo, so it asks first.
 */
export function RunDrawAction({
  contestId,
  entryCount,
  noun,
  picksPerEntry,
}: {
  contestId: string;
  entryCount: number;
  /** What the event's sport calls a participant: "golfer", "horse". */
  noun: SportNoun;
  picksPerEntry: number;
}) {
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  const draw = useWrite(runDrawWrite);
  const drawNow = async () => {
    const outcome = await draw.run({ path: { contestId } });
    if (outcome.saved) setIsConfirmOpen(false);
  };

  function closeDialog() {
    if (!draw.isPending) {
      draw.reset();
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
        error={draw.error !== null ? extractErrorMessage(draw.error, { fallback: displayString('page.contests.drawFailed') }) : null}
        isPending={draw.isPending}
        onCancel={closeDialog}
        onConfirm={() => void drawNow()}
        // Opened by its own button, so the one change the dialog reports is a close (Escape).
        onOpenChange={closeDialog}
        open={isConfirmOpen}
        pendingLabel={displayString('page.contests.drawDrawing')}
        testId="contest-run-draw-dialog"
        title={displayString('page.contests.drawTitle')}
      />
    </>
  );
}
