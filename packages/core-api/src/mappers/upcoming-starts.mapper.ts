/** Upcoming starts mapper (#3065): the service's rows to their DTO. */
import type { LockTime } from '@poolmaster/shared/domain';
import type { UpcomingStartsResponse } from '@poolmaster/shared/dto';
import type { UpcomingStartGame, UpcomingStartSlot, UpcomingStarts } from '../modules/ingestion/upcoming-starts-service';

type SlotDto = UpcomingStartsResponse['slots'][number];

export function toUpcomingStartsResponse(starts: UpcomingStarts): UpcomingStartsResponse {
  return {
    asOf: starts.asOf.toISOString(),
    horizon: starts.horizon,
    window: { from: starts.window.from.toISOString(), to: starts.window.to.toISOString() },
    stateCounts: starts.stateCounts.map(({ watchState, count }) => ({ watchState, count })),
    slots: starts.slots.map(toUpcomingStartSlotDto),
  };
}

function toUpcomingStartSlotDto(slot: UpcomingStartSlot): SlotDto {
  return {
    seasonSlotId: slot.seasonSlotId,
    sportLeague: { id: slot.sportLeague.id, name: slot.sportLeague.name, sport: slot.sportLeague.sport, sportUrlSegment: slot.sportLeague.sportUrlSegment, timeZone: slot.sportLeague.timeZone },
    name: slot.name,
    slotKind: slot.slotKind,
    weekNumber: slot.weekNumber,
    startsAt: slot.startsAt?.toISOString() ?? null,
    status: slot.status,
    event: slot.event === null ? null : { id: slot.event.id, name: slot.event.name.name, weekName: slot.event.name.weekName, status: slot.event.status },
    covered: slot.covered,
    ...toLockFields(slot.lock),
    watchState: slot.watchState,
    minutesToStart: slot.minutesToStart,
    actions: slot.actions,
    openFindings: slot.openFindings.map((finding) => ({ id: finding.id, kind: finding.kind, status: finding.status })),
    games: slot.games.map(toUpcomingStartGameDto),
  };
}

function toUpcomingStartGameDto(game: UpcomingStartGame): SlotDto['games'][number] {
  return {
    id: game.id,
    matchNumber: game.matchNumber,
    gameNumber: game.gameNumber,
    kickoff: game.kickoff?.toISOString() ?? null,
    kickoffPrecision: game.kickoffPrecision,
    kickoffOverrideId: game.kickoffOverrideId,
    status: game.status,
    isNeutralSite: game.isNeutralSite,
    sides: game.sides.map((side) => ({ sideNumber: side.sideNumber, participantName: side.participantName })),
    ...toLockFields(game.lock),
    watchState: game.watchState,
    minutesToStart: game.minutesToStart,
    actions: game.actions,
    openFindings: game.openFindings.map((finding) => ({ id: finding.id, kind: finding.kind, status: finding.status })),
  };
}

/** A row's lock (#3080), or none yet. */
function toLockFields(lock: LockTime | null): Pick<SlotDto, 'locksAt' | 'lockSource'> {
  return { locksAt: lock?.locksAt.toISOString() ?? null, lockSource: lock?.lockSource ?? null };
}
