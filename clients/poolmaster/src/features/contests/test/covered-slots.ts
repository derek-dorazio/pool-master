import { currentCoveredSlot, ParticipantType, SlotKind } from '@poolmaster/shared/domain';
import type { ContestDto } from '@/lib/api';

type ContestEvent = ContestDto['sportEvents'][number];
/** A fixture's event: its entry slot may be left out, and is then its covered slot's (`entrySlotIdOf`). */
type FixtureEvent = Omit<ContestEvent, 'entrySlotId'> & Partial<Pick<ContestEvent, 'entrySlotId'>>;
type ContestEvents = { sportEvents: readonly FixtureEvent[] };

/** The covered slot a fixture gives an event (#2016), which its entries pick and submit on. */
export function entrySlotIdOf(sportEventId: string): string {
  return `contest-slot-${sportEventId}`;
}

/** The event as the API gives it, with its entry slot. */
export function withEntrySlot(sportEvent: FixtureEvent): ContestEvent {
  return { ...sportEvent, entrySlotId: sportEvent.entrySlotId === undefined ? entrySlotIdOf(sportEvent.sportEventId) : sportEvent.entrySlotId };
}

/**
 * A contest's coverage as the API gives it, for a fixture that names only its events: one slot per
 * event, in the events' order, with the current slot worked out by the shared rule at `now`. A
 * fixture that sets `coveredSlots` or `currentSlotId` itself keeps its own.
 */
export function coverageOfEvents(
  { sportEvents }: ContestEvents,
  now: Date = new Date(),
): Pick<ContestDto, 'coveredSlots' | 'currentSlotId'> {
  const coveredSlots: ContestDto['coveredSlots'] = sportEvents.map((sportEvent) => ({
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
    competitionCode: 'REGULAR',
    competitionName: null,
  }));
  const eventsById = new Map(sportEvents.map((sportEvent) => [sportEvent.sportEventId, sportEvent]));
  return { coveredSlots, currentSlotId: currentCoveredSlot(coveredSlots, eventsById, now)?.seasonSlotId ?? null };
}

/** `contest` with the coverage its events give it, unless it names its own. */
export function withCoverage<Contest extends ContestEvents & Partial<Pick<ContestDto, 'coveredSlots' | 'currentSlotId' | 'championshipYear'>>>(
  contest: Contest,
  now?: Date,
): Contest & Pick<ContestDto, 'sportEvents' | 'coveredSlots' | 'currentSlotId' | 'championshipYear'> {
  const derived = coverageOfEvents(contest, now);
  // A fixture's own covered slots give its current slot by the same shared rule.
  const eventsById = new Map(contest.sportEvents.map((sportEvent) => [sportEvent.sportEventId, sportEvent]));
  const ownCurrent = contest.coveredSlots === undefined ? derived.currentSlotId : currentCoveredSlot(contest.coveredSlots, eventsById, now ?? new Date())?.seasonSlotId ?? null;
  return {
    ...contest,
    sportEvents: contest.sportEvents.map(withEntrySlot),
    // A fixture contest counts toward the 2026 championship unless it says otherwise (#2021).
    championshipYear: contest.championshipYear ?? 2026,
    coveredSlots: contest.coveredSlots ?? derived.coveredSlots,
    currentSlotId: contest.currentSlotId !== undefined ? contest.currentSlotId : ownCurrent,
  };
}
