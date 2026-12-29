import { ParticipantType, SlotKind, SportEventStatus } from '@poolmaster/contract';
import type { ContestDetailDto } from '@/lib/api';

type ContestEvents = { sportEvents: readonly ContestDetailDto['sportEvents'][number][] };
type CoveredSlot = ContestDetailDto['coveredSlots'][number];

/**
 * The current slot a fixture's contest answers when it names none: its first covered slot, the one
 * a contest before its first lock opens on. A fixture whose contest has moved on names its own
 * `currentSlotId`, as the API would answer it.
 */
function firstSlotIdOf(coveredSlots: readonly CoveredSlot[]): string | null {
  return coveredSlots.at(0)?.seasonSlotId ?? null;
}

/** The covered slot a fixture gives an event (#2016), which its entries pick and submit on. */
export function entrySlotIdOf(sportEventId: string): string {
  return `contest-slot-${sportEventId}`;
}

/**
 * A contest's coverage as the API gives it, for a fixture that names only its events: one slot per
 * event, in the events' order, its current slot the first. A
 * fixture that sets `coveredSlots` or `currentSlotId` itself keeps its own.
 */
export function coverageOfEvents(
  { sportEvents }: ContestEvents,
  now: Date = new Date(),
): Pick<ContestDetailDto, 'coveredSlots' | 'currentSlotId'> {
  const coveredSlots: ContestDetailDto['coveredSlots'] = sportEvents.map((sportEvent) => {
    // The API reveals a slot's picks from its close (#2633); a fixture's slot closes when its event starts.
    const isRevealed = sportEvent.status !== SportEventStatus.SCHEDULED || new Date(sportEvent.startDate) <= now;
    return {
    contestSeasonSlotId: entrySlotIdOf(sportEvent.sportEventId),
    seasonSlotId: `slot-${sportEvent.sportEventId}`,
    slotDefinitionId: `def-${sportEvent.sportEventId}`,
    key: sportEvent.sportEventId.toUpperCase(),
    name: sportEvent.name,
    slotKind: sportEvent.participantType === ParticipantType.INDIVIDUAL ? SlotKind.TOURNAMENT : SlotKind.WEEK,
    weekNumber: null,
    status: 'SCHEDULED',
    startsAt: null,
    endsAt: null,
    sportEventId: sportEvent.sportEventId,
    // Each event's one slot is its own entry slot: a fixture's entries pick each event on it.
    entrySlotId: entrySlotIdOf(sportEvent.sportEventId),
    competitionCode: 'REGULAR',
    closesAt: sportEvent.startDate,
    isOpen: !isRevealed,
    isRevealed,
  };
  });
  return { coveredSlots, currentSlotId: firstSlotIdOf(coveredSlots) };
}

/** `contest` with the coverage its events give it, unless it names its own. */
export function withCoverage<Contest extends ContestEvents & Partial<Pick<ContestDetailDto, 'coveredSlots' | 'currentSlotId' | 'championshipYear'>>>(
  contest: Contest,
  now?: Date,
): Contest & Pick<ContestDetailDto, 'sportEvents' | 'coveredSlots' | 'currentSlotId' | 'championshipYear'> {
  const derived = coverageOfEvents(contest, now);
  const ownCurrent = contest.coveredSlots === undefined ? derived.currentSlotId : firstSlotIdOf(contest.coveredSlots);
  return {
    ...contest,
    sportEvents: [...contest.sportEvents],
    // A fixture contest counts toward the 2026 championship unless it says otherwise (#2021).
    championshipYear: contest.championshipYear ?? 2026,
    coveredSlots: contest.coveredSlots ?? derived.coveredSlots,
    currentSlotId: contest.currentSlotId !== undefined ? contest.currentSlotId : ownCurrent,
  };
}
