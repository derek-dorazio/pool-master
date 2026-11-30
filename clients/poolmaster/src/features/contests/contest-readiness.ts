import { displayString, enumLabel, sportWord } from '@poolmaster/shared/display-strings';
import type { ContestManagementDetailDto, SportEventDto } from '@/lib/api';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** "2d 14h", "5h 20m" or "12m": how long until a moment, for a countdown that needs no seconds. */
export function formatTimeUntil(target: string, now: Date = new Date()) {
  const remaining = new Date(target).getTime() - now.getTime();
  if (remaining <= 0) {
    return 'Closed';
  }
  const days = Math.floor(remaining / DAY_MS);
  const hours = Math.floor((remaining % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((remaining % HOUR_MS) / 60_000);
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

/** "in 6 days", "tomorrow", "today": when an event starts, in whole days from now. */
export function formatStartsIn(startDate: string, now: Date = new Date()) {
  const days = Math.ceil((new Date(startDate).getTime() - now.getTime()) / DAY_MS);
  if (days <= 0) {
    return 'today';
  }
  return days === 1 ? 'tomorrow' : `in ${days} days`;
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
  const tiers = `${event.tierCount} tier${event.tierCount === 1 ? '' : 's'}`;

  return [
    {
      id: 'released',
      isMet: isReleased,
      label: isReleased ? 'Event released' : 'Event not released yet',
    },
    {
      id: 'field',
      isMet: hasField,
      label: !hasField
        ? `No ${sportWord(event.sport, 'participant', { count: 0 })} loaded yet`
        : event.tierCount > 0 ? `${golfers} in ${tiers}` : golfers,
    },
    {
      id: 'can-open',
      isMet: contest.openBlockedBy === null,
      label: contest.openBlockedBy !== null
        ? enumLabel('ContestOpeningReason', contest.openBlockedBy)
        : contest.startsAt ? `Entries close ${formatStartsIn(contest.startsAt, now)}` : displayString('word.entriesCloseAtFirstGame'),
    },
  ];
}
