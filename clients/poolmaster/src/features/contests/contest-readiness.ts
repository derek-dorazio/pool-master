import { ContestOpeningReason } from '@poolmaster/contract';
import { displayString, enumLabel, sportWord } from '@poolmaster/contract/display-strings';
import type { ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import { daysUntil, type CheckItem } from '@/features/shared/ui';
import type { AsOf } from '@/lib/timed-read';

/**
 * "in 6 days", "tomorrow", "today": when an event starts, in whole days from now, as contest setup
 * says it. Worded apart from an event page's Coming up card on purpose (`formatStartsIn` there): that
 * card also says "Under way" and "Date to be set" and counts in weeks past two.
 */
export function formatEventStartsIn(startDate: string, now: Date = new Date()) {
  const days = daysUntil(startDate, now);
  if (days <= 0) {
    return displayString('page.contests.readyToday');
  }
  return days === 1 ? displayString('page.contests.readyTomorrow') : displayString('page.contests.readyInDays', { days });
}

/** What the readiness checks read of the contest: its lock and what holds Open back, both the API's (#2015, #3079). */
type ReadinessContest = Pick<ContestManagementDetailDto, 'openBlockedBy'> & { locksAt: string | null | undefined };

/**
 * What must hold before a contest can open to its league, as the API decides it (#2015, #2672):
 * `openBlockedBy` is the one rule, the same the Open action applies, and its reason is shown as the
 * API names it: the event not released, no field loaded, the cutoff passed, the first slot's teams
 * or player tiers not ready. The page works out no reason of its own. Beside it, once the API no
 * longer waits on the field, the field's size and tiers, the API's counts.
 */
export function getContestReadinessChecks(
  event: SportEventDto,
  contest: ReadinessContest,
  asOf: AsOf | null,
): CheckItem[] {
  const waitsForField = contest.openBlockedBy === ContestOpeningReason.EVENT_NOT_RELEASED || contest.openBlockedBy === ContestOpeningReason.FIELD_NOT_LOADED;
  // The field's size is the API's count of its rows (#2047); the word is the sport's own.
  const golfers = `${String(event.participantCount)} ${sportWord(event.sport, 'participant', { count: event.participantCount })}`;
  const tiers = displayString('page.contests.readyTiers', { count: event.tierCount });

  return [
    ...(waitsForField ? [] : [{
      id: 'field',
      isMet: true,
      label: event.tierCount > 0 ? displayString('page.contests.readyFieldInTiers', { field: golfers, tiers }) : golfers,
    }]),
    ...canOpenCheck(contest, asOf),
  ];
}

/** Whether it can open, by the API's `openBlockedBy`: its reason, or when entries close, once the read the days count from has answered. */
function canOpenCheck({ locksAt, openBlockedBy }: ReadinessContest, asOf: AsOf | null): CheckItem[] {
  const id = 'can-open';
  if (openBlockedBy !== null) return [{ id, isMet: false, label: enumLabel('ContestOpeningReason', openBlockedBy) }];
  if (!locksAt) return [{ id, isMet: true, label: displayString('word.opensOnceGameTimeSet') }];
  return asOf === null ? [] : [{ id, isMet: true, label: displayString('page.contests.readyEntriesClose'), until: { at: locksAt, asOf } }];
}
