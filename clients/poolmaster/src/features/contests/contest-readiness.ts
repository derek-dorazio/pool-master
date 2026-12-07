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
 * What must hold before a contest can open to its league: its event is released with its field
 * loaded (the event's `readinessReasons`), and the contest itself can open now (`openBlockedBy`:
 * its cutoff has not passed, and a field contest's first-slot teams are decided). Every fact is
 * the API's; the server still has the last word when the contest opens.
 */
export function getContestReadinessChecks(
  event: SportEventDto,
  contest: ReadinessContest,
  now: Date = new Date(),
): ContestReadinessCheck[] {
  const isReleased = !event.readinessReasons.includes('EVENT_NOT_RELEASED');
  const hasField = !event.readinessReasons.includes('FIELD_NOT_LOADED');
  // The field's size is the API's count of its rows (#2047); the word is the sport's own.
  const golfers = `${String(event.participantCount)} ${sportWord(event.sport, 'participant', { count: event.participantCount })}`;
  const tiers = displayString('page.contests.readyTiers', { count: event.tierCount });

  return [
    {
      id: 'released',
      isMet: isReleased,
      label: isReleased ? displayString('page.contests.readyEventReleased') : displayString('page.contests.readyEventNotReleased'),
    },
    {
      id: 'field',
      isMet: hasField,
      label: !hasField
        ? displayString('page.contests.readyNoField', { participants: sportWord(event.sport, 'participant', { count: 0 }) })
        : event.tierCount > 0 ? displayString('page.contests.readyFieldInTiers', { field: golfers, tiers }) : golfers,
    },
    {
      id: 'can-open',
      isMet: contest.openBlockedBy === null,
      label: contest.openBlockedBy !== null
        ? enumLabel('ContestOpeningReason', contest.openBlockedBy)
        : contest.startsAt ? displayString('page.contests.readyEntriesClose', { when: formatEventStartsIn(contest.startsAt, now) }) : displayString('word.entriesCloseAtFirstGame'),
    },
  ];
}
