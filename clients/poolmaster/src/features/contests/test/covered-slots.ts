import { currentCoveredSlot, ParticipantType, SlotKind, SportEventStatus, type CoveredSlotTiming } from '@poolmaster/shared/domain';
import type { ContestDto } from '@/lib/api';

type ContestEvents = { sportEvents: readonly ContestDto['sportEvents'][number][] };
type CoveredSlot = ContestDto['coveredSlots'][number];

/**
 * What the shared "slot started" rule reads of a fixture's covered slot. The DTO carries no test
 * flag, so a slot the fixture gave no start goes by its event, as a test slot does; one with a
 * start goes by it, as a synced slot does.
 */
function timingOf(slot: CoveredSlot): CoveredSlotTiming & { seasonSlotId: string } {
  return {
    seasonSlotId: slot.seasonSlotId,
    sportEventId: slot.sportEventId,
    status: slot.status,
    startsAt: slot.startsAt === null ? null : new Date(slot.startsAt),
    isTestData: slot.startsAt === null,
  };
}

/** The fixture's current slot by the shared rule (#2014), at `now`. */
function currentSlotIdOf(coveredSlots: readonly CoveredSlot[], sportEvents: ContestEvents['sportEvents'], now: Date): string | null {
  const eventsById = new Map(sportEvents.map((sportEvent) => [sportEvent.sportEventId, { status: sportEvent.status, startDate: new Date(sportEvent.startDate) }]));
  return currentCoveredSlot(coveredSlots.map(timingOf), eventsById, now)?.seasonSlotId ?? null;
}

/** The covered slot a fixture gives an event (#2016), which its entries pick and submit on. */
export function entrySlotIdOf(sportEventId: string): string {
  return `contest-slot-${sportEventId}`;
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
    // Each event's one slot is its own entry slot: a fixture's entries pick each event on it.
    entrySlotId: entrySlotIdOf(sportEvent.sportEventId),
    competitionCode: 'REGULAR',
    competitionName: null,
    // The API reveals a slot's picks from its close (#2633); a fixture's slot closes when its event starts.
    isRevealed: sportEvent.status !== SportEventStatus.SCHEDULED || new Date(sportEvent.startDate) <= now,
  }));
  return { coveredSlots, currentSlotId: currentSlotIdOf(coveredSlots, sportEvents, now) };
}

/** `contest` with the coverage its events give it, unless it names its own. */
export function withCoverage<Contest extends ContestEvents & Partial<Pick<ContestDto, 'coveredSlots' | 'currentSlotId' | 'championshipYear'>>>(
  contest: Contest,
  now?: Date,
): Contest & Pick<ContestDto, 'sportEvents' | 'coveredSlots' | 'currentSlotId' | 'championshipYear'> {
  const derived = coverageOfEvents(contest, now);
  // A fixture's own covered slots give its current slot by the same shared rule.
  const ownCurrent = contest.coveredSlots === undefined ? derived.currentSlotId : currentSlotIdOf(contest.coveredSlots, contest.sportEvents, now ?? new Date());
  return {
    ...contest,
    sportEvents: [...contest.sportEvents],
    // A fixture contest counts toward the 2026 championship unless it says otherwise (#2021).
    championshipYear: contest.championshipYear ?? 2026,
    coveredSlots: contest.coveredSlots ?? derived.coveredSlots,
    currentSlotId: contest.currentSlotId !== undefined ? contest.currentSlotId : ownCurrent,
  };
}
