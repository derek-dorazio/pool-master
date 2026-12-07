import { ContestOpeningReason } from '@poolmaster/shared/domain';
import { displayString, enumLabel, sportWord } from '@poolmaster/shared/display-strings';
import type { ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import { daysUntil } from '@/features/shared/ui';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** "2d 14h", "5h 20m" or "12m": how long until a moment, for a countdown that needs no seconds. */
export function formatTimeUntil(target: string, now: Date = new Date()) {
  const remaining = new Date(target).getTime() - now.getTime();
  if (remaining <= 0) {
    return displayString('page.contests.readyClosed');
  }
  const days = Math.floor(remaining / DAY_MS);
  const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((remaining % HOUR_MS) / 60_000);
  if (days > 0) {
    return displayString('page.contests.readyDaysHours', { days, hours });
  }
  return hours > 0 ? displayString('page.contests.readyHoursMinutes', { hours, minutes }) : displayString('page.contests.readyMinutes', { minutes });
}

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

export type ContestReadinessCheck = { id: string; isMet: boolean; label: string };

/** What the readiness checks read of the contest: its computed start and what holds Open back, both the API's (#2015). */
type ReadinessContest = Pick<ContestManagementDetailDto, 'openBlockedBy'> & { startsAt: string | null | undefined };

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
  now: Date = new Date(),
): ContestReadinessCheck[] {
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
    {
      id: 'can-open',
      isMet: contest.openBlockedBy === null,
      label: contest.openBlockedBy !== null
        ? enumLabel('ContestOpeningReason', contest.openBlockedBy)
        : contest.startsAt ? displayString('page.contests.readyEntriesClose', { when: formatEventStartsIn(contest.startsAt, now) }) : displayString('word.entriesCloseAtFirstGame'),
    },
  ];
}
