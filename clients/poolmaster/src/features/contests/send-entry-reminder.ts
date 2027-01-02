import { displayString } from '@poolmaster/contract/display-strings';
import { sendContestEntryReminderMutation, type ContestDetailDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { actionOf, formatDateWords, refusalOf, type ActionData, type DisplayPreferences } from '@/features/shared/ui';
import { contestReads } from './use-contest-query';

/** Emails the members of teams that have not entered yet, once. The API answers how many people it went to. */
const sendEntryReminderWrite = apiWrite(sendContestEntryReminderMutation, {
  invalidates: (_answer, request) => contestReads(request.path.contestId),
  saved: ({ consequence }) => ({ title: displayString('page.contests.sendReminderDone', { count: consequence.peopleCount }), tone: 'success' }),
  refused: { fallback: displayString('page.contests.sendReminderFailed') },
  asks: {
    title: () => displayString('page.contests.sendReminderTitle'),
    sentence: () => displayString('page.contests.sendReminderFacts'),
    confirmLabel: displayString('page.contests.sendReminder'),
  },
  log: { feature: 'contest-page', action: 'contestEntry.remind' },
});

/**
 * "Send reminder", as an action for the contest page's header: offered to whom the contest read
 * answers an `entryReminder`, and held with the API's reason while it may not go, which just after
 * one was sent names when the next may.
 */
export function sendEntryReminderAction(contest: Pick<ContestDetailDto, 'id' | 'leagueId'>, offer: NonNullable<ContestDetailDto['entryReminder']>, displayPreferences: DisplayPreferences): ActionData {
  return actionOf.runs({
    action: { write: sendEntryReminderWrite, request: { path: { id: contest.leagueId, contestId: contest.id } } },
    apiAction: 'send-reminder',
    label: displayString('page.contests.sendReminder'),
    refusal: refusalOf('EntryReminderBlock', offer.block, { when: offer.availableAgainAt && formatDateWords(offer.availableAgainAt, displayPreferences) }),
    testId: 'contest-board-send-reminder',
  });
}
