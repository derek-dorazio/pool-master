import { displayString } from '@poolmaster/contract/display-strings';
import { EntryReminderBlock, PlanFeature } from '@poolmaster/contract';
import { useState } from 'react';
import { sendContestEntryReminderMutation, type ContestDetailDto } from '@/lib/api';
import { PlanNote } from '@/features/plans/plan-note';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { extractErrorMessage } from '@/lib/errors';
import { Button, ConfirmDialog, DateDisplay, Text } from '@/features/shared/ui';
import { contestReads } from './use-contest-query';

const sendReminderWrite = apiWrite(sendContestEntryReminderMutation, {
  invalidates: (_answer, request) => contestReads(request.path.contestId),
  saved: ({ consequence }) => ({ title: displayString('page.contests.sendReminderDone', { count: consequence.peopleCount }), tone: 'success' }),
  log: { feature: 'send-reminder-action', action: 'contest.entryReminder.send' },
});

/**
 * "Send reminder": the commissioner emails the members of teams not entered yet, once. Whether
 * they may now is the contest read's `entryReminder`: a plan without entry reminders keeps the
 * button, disabled, with the plan that has them; just after one was sent it says from when the
 * next may go. The API answers how many people it went to, and a refusal shows inside the dialog.
 */
export function SendReminderAction({ contest, leagueCode, offer }: {
  contest: Pick<ContestDetailDto, 'id' | 'leagueId'>;
  leagueCode: string;
  offer: NonNullable<ContestDetailDto['entryReminder']>;
}) {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const send = useWrite(sendReminderWrite);
  const sendNow = async () => {
    const outcome = await send.run({ path: { id: contest.leagueId, contestId: contest.id } });
    if (outcome.saved) setIsDialogOpen(false);
  };

  // Entries that take nobody more leave nobody to remind.
  if (offer.block === EntryReminderBlock.ENTRIES_CLOSED) {
    return null;
  }

  return (
    <>
      <Button
        data-action="send-reminder"
        data-testid="contest-board-send-reminder"
        disabled={offer.block !== null}
        onClick={() => {
          send.reset();
          setIsDialogOpen(true);
        }}
        size="xs"
        variant="secondary"
      >
        {displayString('page.contests.sendReminder')}
      </Button>
      {offer.block === EntryReminderBlock.NOT_IN_PLAN ? (
        <PlanNote features={[PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER]} leagueCode={leagueCode} testId="contest-board-send-reminder-plan" />
      ) : null}
      {offer.availableAgainAt ? (
        <Text as="span" data-testid="contest-board-send-reminder-again" variant="meta">
          {displayString('page.contests.sendReminderAgainFrom')} <DateDisplay tone="inherit" value={offer.availableAgainAt} />
        </Text>
      ) : null}
      <ConfirmDialog
        confirmLabel={displayString('page.contests.sendReminder')}
        confirmTestId="contest-board-send-reminder-confirm"
        description={displayString('page.contests.sendReminderFacts')}
        error={send.error !== null
          ? extractErrorMessage(send.error, { fallback: displayString('page.contests.sendReminderFailed') })
          : null}
        isPending={send.isPending}
        onCancel={() => setIsDialogOpen(false)}
        onConfirm={() => void sendNow()}
        // Opened by its button, so the one change the dialog reports is a close (Escape).
        onOpenChange={() => setIsDialogOpen(false)}
        open={isDialogOpen}
        pendingLabel={displayString('page.contests.sendReminderSending')}
        testId="contest-board-send-reminder-dialog"
        title={displayString('page.contests.sendReminderTitle')}
      />
    </>
  );
}
