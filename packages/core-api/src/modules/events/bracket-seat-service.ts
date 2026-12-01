/**
 * A postseason event's Season bracket seats (#2182): the one writer of a seat's team. The feed
 * fills a seat where it sends seeds (the event's field sync, `seatedBracket`); a root admin fills
 * the rest from the published bracket in the slot dialog (`setSlotSeats`). Seeds are never worked
 * out. While the field is known and a seat is empty, a BRACKET_SEATS_EMPTY finding stays open, and
 * the SEATS_FILLED ready check holds the release inside the league's automatic release window.
 *
 * A seated team's field row carries its seat's seed, which seed tiers and prices, the upset bonus
 * and SEEDS_PRESENT read; a team that loses its seat loses that seed.
 *
 * The bracket is built from the seats on the event's field sync, so a root admin's seats show in it
 * once that sync runs (Sync now runs it at once).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { BracketMatchHolder, BracketSeatRepository, BracketSeatTeam, EventBracketSeats, FieldSeed, SportEventParticipantRepository, SportEventRepository } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, SportEventStatus, type BracketSeat, type SportEvent } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { SportEventError } from './errors';
import { seatChangeProblem, seatGroupChoices, seatTeamsFromField, seededBracketOf, withSeatTeams, type SeatChoiceRow, type SeatFieldRow } from './seeded-bracket';
import type { BracketMatchInput } from './sport-event-bracket-service';

export interface BracketSeatServiceDeps {
  sportEvents: Pick<SportEventRepository, 'findById'>;
  seats: Pick<BracketSeatRepository, 'findForEvent' | 'setTeams' | 'findMatchHolders'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent'>;
  logger?: FastifyBaseLogger;
}

/** An event's bracket as its seats make it: none, seats the rule cannot read, or its matches. */
export type SeatedBracket = { kind: 'NONE' } | { kind: 'UNREADABLE' } | { kind: 'SEATED'; bracket: BracketMatchInput[] };

/** One seed group of a slot's seats, with the field rows a seat of it can take. */
export interface SlotSeatGroup {
  id: string;
  name: string;
  /** The event's active field rows in the group's conference (every one, for a league-wide group), in field order. */
  choices: string[];
}

/** One seat of a slot as the slot dialog reads it. */
export interface SlotSeat {
  id: string;
  seedGroupId: string;
  seed: number;
  /** Its match in its slot; null for a seat that waits out a reseeded round (the NFL's 1 seeds). */
  matchNumber: number | null;
  /** Whether a team holds it. */
  filled: boolean;
  /** The field row of the team that holds it; null while it is empty or its team is not in the field. */
  sportEventParticipantId: string | null;
}

/** A slot's seats as the slot dialog reads them. */
export interface SlotSeats {
  seasonSlotId: string;
  /** Whether a root admin can set them now: only while the event is a draft. */
  editable: boolean;
  groups: SlotSeatGroup[];
  seats: SlotSeat[];
}

/** A root admin's change to one seat: the field row whose team takes it, or null to empty it. */
export interface SlotSeatChange {
  seatId: string;
  sportEventParticipantId: string | null;
}

export class BracketSeatService {
  constructor(private readonly deps: BracketSeatServiceDeps) {}

  /**
   * A draft's bracket from its Season's seats, on its field sync: each seat takes the field team the
   * feed seeded into it, then the generic rule lays the seats onto the event's rounds. NONE for an
   * event with no seats; UNREADABLE for seats whose shape the rule cannot read, with an ERROR
   * finding. The empty-seat finding follows what the seats hold now.
   */
  async seatedBracket(event: Pick<SportEvent, 'id' | 'sportLeagueId'>, neutralRounds: ReadonlySet<number>): Promise<SeatedBracket> {
    const data = await this.deps.seats.findForEvent(event.id);
    if (data === null) return { kind: 'NONE' };
    const field = await this.deps.field.findBySportEvent(event.id);
    const teams = seatTeamsFromField(data, field);
    const seats = withSeatTeams(data.seats, teams);
    // A seat set by hand gives its team its seed back after a sync whose feed sent that team none.
    const seeds = fieldSeedsOf(seats, field);
    if (teams.length > 0 || seeds.length > 0) await this.deps.seats.setTeams(teams, seeds);
    await this.followEmptySeats(event, field.length > 0 ? seats.filter((seat) => seat.participantId === null).length : 0);
    const built = seededBracketOf(data, seats, field, neutralRounds);
    const unreadable = { kind: ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, sportLeagueId: event.sportLeagueId, sportEventId: event.id };
    if ('problems' in built) {
      this.deps.logger?.error({ sportEventId: event.id, problems: built.problems }, 'Left a seeded event\'s bracket unloaded: the rule cannot read its seats');
      await this.deps.findings.raise([{ ...unreadable, severity: ProviderSyncFindingSeverity.ERROR, providerId: null, providerValue: null, providerValueName: null }]);
      return { kind: 'UNREADABLE' };
    }
    await this.deps.findings.resolveOfEvent(unreadable);
    return { kind: 'SEATED', bracket: built.bracket };
  }

  /**
   * The seats of one of the event's slots, with the field rows each seed group's seats can take;
   * none for an event whose slots have no seats. 404 EVENT_NOT_FOUND; 404 SEASON_SLOT_NOT_FOUND
   * for a slot that is none of a seated event's rounds.
   */
  async slotSeats(sportEventId: string, seasonSlotId: string): Promise<SlotSeats> {
    const { event, data, field } = await this.readSlot(sportEventId, seasonSlotId);
    return data === null ? { seasonSlotId, editable: false, groups: [], seats: [] } : viewOf(event, data, field, seasonSlotId);
  }

  /**
   * A root admin sets seats of one slot from the published bracket, all or none. 404 as
   * `slotSeats`; 422 BRACKET_SEAT_NOT_IN_SLOT on an event with no seats; 409 SPORT_EVENT_BRACKET_LOCKED once the event is released; 422
   * BRACKET_SEAT_NOT_IN_SLOT for a seat of another slot, BRACKET_SEAT_TEAM_NOT_IN_FIELD for a row
   * that is not an active team of the field, BRACKET_SEAT_TEAM_NOT_IN_GROUP for a team outside the
   * seat's conference, BRACKET_SEAT_TEAM_TAKEN for a team that would hold two of the event's seats.
   * Each seated team's field row takes its seat's seed in the same write, and a team taken out of
   * its seat loses its seed. The empty-seat finding follows the seats it leaves.
   */
  async setSlotSeats(sportEventId: string, seasonSlotId: string, changes: readonly SlotSeatChange[], userId: string): Promise<SlotSeats> {
    const { event, data, field } = await this.readSlot(sportEventId, seasonSlotId);
    if (data === null) {
      throw new SportEventError(`Sport event ${sportEventId} has no bracket seats.`, 'BRACKET_SEAT_NOT_IN_SLOT', 422);
    }
    if (event.status !== SportEventStatus.DRAFT) {
      throw new SportEventError(`Sport event ${sportEventId} has been released, so its bracket seats are locked.`, 'SPORT_EVENT_BRACKET_LOCKED', 409);
    }
    const problem = seatChangeProblem(data, field, seasonSlotId, changes);
    if (problem !== null) {
      this.deps.logger?.warn({ sportEventId, seasonSlotId, problem }, 'Refused a root admin\'s bracket seats');
      throw new SportEventError(problem.message, problem.code, 422);
    }
    const participantOf = new Map(field.map((row) => [row.id, row.participantId]));
    const teams: BracketSeatTeam[] = changes.map((change) => ({
      seatId: change.seatId,
      participantId: change.sportEventParticipantId === null ? null : participantOf.get(change.sportEventParticipantId) ?? null,
    }));
    const seats = withSeatTeams(data.seats, teams);
    const seated = new Set(seats.flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId])));
    const unseated = new Set(data.seats.flatMap((seat) => (seat.participantId === null || seated.has(seat.participantId) ? [] : [seat.participantId])));
    await this.deps.seats.setTeams(teams, fieldSeedsOf(seats, field, unseated));
    await this.followEmptySeats(event, field.length > 0 ? seats.filter((seat) => seat.participantId === null).length : 0);
    this.deps.logger?.info({ action: 'events.bracketSeats.set', sportEventId, seasonSlotId, userId, seats: teams }, 'A root admin set bracket seats');
    return viewOf(event, { ...data, seats }, field, seasonSlotId);
  }

  /**
   * Each match of these Season slots whose two teams are known, by the feed ids the league's
   * selected provider mapping's provider has for them (#2182): a first-round match from its seats, a later one from its event's stored sides
   * once its winners advance. The events sync places a game the feed names no round for in the
   * slot of the match its two teams hold. A fixed number of reads.
   */
  async matchHolders(seasonSlotIds: readonly string[], sportLeagueProviderMappingId: string): Promise<BracketMatchHolder[]> {
    return this.deps.seats.findMatchHolders(seasonSlotIds, sportLeagueProviderMappingId);
  }

  private async readSlot(sportEventId: string, seasonSlotId: string): Promise<{ event: SportEvent; data: EventBracketSeats | null; field: SeatChoiceRow[] }> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (event === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    const [data, field] = await Promise.all([this.deps.seats.findForEvent(sportEventId), this.deps.field.findBySportEvent(sportEventId)]);
    if (data !== null && !data.rounds.some((round) => round.seasonSlotId === seasonSlotId)) {
      throw new SportEventError(`Sport event ${sportEventId} has no bracket seats on Season slot ${seasonSlotId}.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    return { event, data, field };
  }

  /** The event's empty-seat finding: open while `emptyCount` seats are empty, resolved at none. */
  private async followEmptySeats(event: Pick<SportEvent, 'id' | 'sportLeagueId'>, emptyCount: number): Promise<void> {
    const subject = { kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, sportLeagueId: event.sportLeagueId, sportEventId: event.id };
    if (emptyCount === 0) {
      await this.deps.findings.resolveOfEvent(subject);
      return;
    }
    await this.deps.findings.raise([{ ...subject, severity: ProviderSyncFindingSeverity.WARNING, providerId: null, providerValue: null, providerValueName: null }]);
  }
}

/**
 * The field seeds the seats give: each seated team's row its seat's seed, and each row of an
 * `unseated` team (one that just lost its seat) none; only the rows whose seed changes.
 */
function fieldSeedsOf(seats: readonly BracketSeat[], field: readonly SeatFieldRow[], unseated: ReadonlySet<string> = new Set()): FieldSeed[] {
  const seedOf = new Map(seats.flatMap((seat) => (seat.participantId === null ? [] : [[seat.participantId, seat.seed] as const])));
  return field.flatMap((row) => {
    const seed = seedOf.get(row.participantId) ?? (unseated.has(row.participantId) ? null : undefined);
    return seed === undefined || seed === (row.seedNumber ?? null) ? [] : [{ sportEventParticipantId: row.id, seedNumber: seed }];
  });
}

function viewOf(event: SportEvent, data: EventBracketSeats, field: readonly SeatChoiceRow[], seasonSlotId: string): SlotSeats {
  const rowOf = new Map(field.map((row) => [row.participantId, row.id]));
  const groupOrder = new Map(data.seedGroups.map((group, index) => [group.id, index]));
  const seats = data.seats
    .filter((seat) => seat.slotId === seasonSlotId)
    .sort((left, right) => (groupOrder.get(left.seedGroupId) ?? 0) - (groupOrder.get(right.seedGroupId) ?? 0) || left.seed - right.seed);
  const groupIds = new Set(seats.map((seat) => seat.seedGroupId));
  return {
    seasonSlotId,
    editable: event.status === SportEventStatus.DRAFT,
    groups: seatGroupChoices(data, field).filter((group) => groupIds.has(group.id)),
    seats: seats.map((seat) => ({
      id: seat.seatId,
      seedGroupId: seat.seedGroupId,
      seed: seat.seed,
      matchNumber: seat.matchNumber,
      filled: seat.participantId !== null,
      sportEventParticipantId: seat.participantId === null ? null : rowOf.get(seat.participantId) ?? null,
    })),
  };
}
