/**
 * A postseason event's Season bracket seats (#2182): the one writer of a seat's team. Every seat is
 * set by a root admin, per Season slot, before or after the postseason's event exists: keyed in or
 * pasted from the published bracket (`setSeasonSlotSeats`, #2053), or loaded with one press from a
 * provider that sends seeds (`loadProviderSeeds`, 10h.2c.4), then reviewed. Nothing seeds a seat on
 * its own, and seeds are never worked out. While the field is known and a seat is empty, a
 * BRACKET_SEATS_EMPTY finding stays open, and the SEATS_FILLED ready check holds the release inside
 * the league's automatic release window.
 *
 * A seated team's field row carries its seat's seed, which seed tiers and prices, the upset bonus
 * and SEEDS_PRESENT read; a team that loses its seat loses that seed. The feed gives a seated
 * event's field no seed of its own.
 *
 * The bracket is built from the seats on the event's field sync, so a root admin's seats show in it
 * once that sync runs (Sync now runs it at once).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { BracketMatchHolder, BracketSeatRepository, BracketSeatTeam, FieldSeed, SeasonSlotBracketSeats, SportEventParticipantRepository } from '@poolmaster/shared/db';
import { ProviderPlayoffSeeds, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type BracketSeat, type SportEvent } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { SportEventError } from './errors';
import { providerSeedChanges, seasonSeatChangeProblem, seededBracketOf, withSeatTeams, type SeasonSeatChange, type SeatFieldRow } from './seeded-bracket';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import type { BracketMatchInput } from './sport-event-bracket-service';

export interface BracketSeatServiceDeps {
  seats: Pick<BracketSeatRepository, 'findForEvent' | 'setTeams' | 'findMatchHolders' | 'findForSeasonSlot'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfEvent'>;
  /** The league's provider, read for its seeds only when a root admin loads them. */
  providerSeeds: Pick<ProviderSeasonScheduleReader, 'listPlayoffSeeds'>;
  logger?: FastifyBaseLogger;
}

/** An event's bracket as its seats make it: none, seats the rule cannot read, or its matches. */
export type SeatedBracket = { kind: 'NONE' } | { kind: 'UNREADABLE' } | { kind: 'SEATED'; bracket: BracketMatchInput[] };

/** A Season slot's seats as a root admin sets them, before or after its event exists (#2053). */
export interface SeasonSlotSeats {
  seasonSlotId: string;
  /** Whether a root admin can set them now: until the event playing the slot is released. */
  editable: boolean;
  /** The event playing the slot, whose field a write changes; null while none does. */
  sportEventId: string | null;
  groups: { id: string; name: string }[];
  /** Every team of the Season, by name: what a root admin seats (#2053). */
  teams: { participantId: string; name: string }[];
  /** Whether the league's provider sends its playoff seeds, which a root admin can load (10h.2c.4). */
  providerSeeds: ProviderPlayoffSeeds;
  seats: { id: string; seedGroupId: string; seed: number; matchNumber: number | null; participantId: string | null }[];
}

/** The one writer of a Season bracket seat's team; seeds are set here, never derived. */
export class BracketSeatService {
  constructor(private readonly deps: BracketSeatServiceDeps) {}

  /**
   * A draft's bracket from its Season's seats, on its field sync: the generic rule lays the seats a
   * root admin set onto the event's rounds. The sync seats no team (10h.2c.4). NONE for an event
   * with no seats; UNREADABLE for seats whose shape the rule cannot read, with an ERROR finding. The
   * empty-seat finding follows what the seats hold now.
   */
  async seatedBracket(event: Pick<SportEvent, 'id' | 'sportLeagueId'>, neutralRounds: ReadonlySet<number>): Promise<SeatedBracket> {
    const data = await this.deps.seats.findForEvent(event.id);
    if (data === null) return { kind: 'NONE' };
    const field = await this.deps.field.findBySportEvent(event.id);
    const seats = data.seats;
    // A seated team that joins the field takes its seat's seed.
    const seeds = fieldSeedsOf(seats, field);
    if (seeds.length > 0) await this.deps.seats.setTeams([], seeds);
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

  async matchHolders(sportLeagueSeasonId: string, seasonSlotIds: readonly string[], sportLeagueProviderMappingId: string): Promise<BracketMatchHolder[]> {
    return this.deps.seats.findMatchHolders(sportLeagueSeasonId, seasonSlotIds, sportLeagueProviderMappingId);
  }

  /**
   * A Season slot's seats with the Season's teams each seed group's seats can take (#2053): set
   * before the postseason's event exists, so a league whose feed sends no seeds can start, and a
   * bye seat can take a team before it plays. 404 SEASON_SLOT_NOT_FOUND.
   */
  async seasonSlotSeats(seasonSlotId: string): Promise<SeasonSlotSeats> {
    return seasonViewOf(await this.readSeasonSlot(seasonSlotId));
  }

  /**
   * A root admin sets a Season slot's seats from the published bracket, all or none (#2053). 404 as
   * `seasonSlotSeats`; 409 SPORT_EVENT_BRACKET_LOCKED once the event playing the slot is released;
   * 422 BRACKET_SEAT_NOT_IN_SLOT for a seat of another slot, BRACKET_SEAT_TEAM_NOT_IN_SEASON for a
   * team that is not one of the Season's, BRACKET_SEAT_TEAM_NOT_IN_GROUP for a team outside the
   * seat's conference, BRACKET_SEAT_TEAM_TAKEN for a team that would hold two of the competition's
   * seats. Where an event plays the slot, its field's seeds and empty-seat finding follow, as when
   * the seats are set on the event.
   */
  async setSeasonSlotSeats(seasonSlotId: string, changes: readonly SeasonSeatChange[], userId: string): Promise<SeasonSlotSeats> {
    const data = await this.readEditableSeasonSlot(seasonSlotId);
    const view = await this.writeSeasonSlotSeats(data, changes);
    this.deps.logger?.info({ action: 'events.seasonBracketSeats.set', seasonSlotId, sportEventId: data.event?.id ?? null, userId, seats: changes }, 'A root admin set Season bracket seats');
    return view;
  }

  /**
   * A root admin loads a Season slot's seats from the seeds the league's provider sends (#2182,
   * 10h.2c.4), with one read of the provider, through the same write as `setSeasonSlotSeats`: each
   * seeded team takes the slot's seat with its seed in its group (`providerSeedChanges`), and a seat
   * the provider seeds nowhere keeps its team. The admin then reviews the seats and corrects any by
   * the same PUT. 404 and 409 as `setSeasonSlotSeats`; 422 PROVIDER_PLAYOFF_SEEDS_NOT_SENT for a
   * league whose provider sends no seeds, SPORT_LEAGUE_SEASON_NOT_MAPPED for a Season the provider
   * has no id for, and the provider's refusal as the sync reads it.
   */
  async loadProviderSeeds(seasonSlotId: string, userId: string): Promise<SeasonSlotSeats> {
    const data = await this.readEditableSeasonSlot(seasonSlotId);
    if (data.providerSeeds !== ProviderPlayoffSeeds.SENT) {
      throw new SportEventError(`Season slot ${seasonSlotId}'s league's provider sends no playoff seeds.`, 'PROVIDER_PLAYOFF_SEEDS_NOT_SENT', 422);
    }
    if (data.providerSeasonId === null) {
      throw new SportEventError(`Season slot ${seasonSlotId}'s Season has no id at the league's provider.`, 'SPORT_LEAGUE_SEASON_NOT_MAPPED', 422);
    }
    const seeds = await this.deps.providerSeeds.listPlayoffSeeds(data.sportLeagueId, data.providerSeasonId);
    const changes = providerSeedChanges(data, seeds);
    const view = await this.writeSeasonSlotSeats(data, changes);
    this.deps.logger?.info(
      { action: 'events.seasonBracketSeats.loaded', seasonSlotId, sportEventId: data.event?.id ?? null, userId, providerSeeds: seeds.length, seats: changes },
      'A root admin loaded Season bracket seats from the provider\'s seeds',
    );
    return view;
  }

  /**
   * A Season slot's seats, refused once the event playing the slot is released: 404
   * SEASON_SLOT_NOT_FOUND, 409 SPORT_EVENT_BRACKET_LOCKED.
   */
  private async readEditableSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats> {
    const data = await this.readSeasonSlot(seasonSlotId);
    if (data.event !== null && !data.event.isDraft) {
      throw new SportEventError(`Sport event ${data.event.id} has been released, so its bracket seats are locked.`, 'SPORT_EVENT_BRACKET_LOCKED', 409);
    }
    return data;
  }

  /**
   * The one write of a Season slot's seats, all or none, held to `seasonSeatChangeProblem` (422 with
   * its code). Where an event plays the slot, its field's seeds and empty-seat finding follow.
   */
  private async writeSeasonSlotSeats(data: SeasonSlotBracketSeats, changes: readonly SeasonSeatChange[]): Promise<SeasonSlotSeats> {
    const problem = seasonSeatChangeProblem(data, changes);
    if (problem !== null) {
      this.deps.logger?.warn({ seasonSlotId: data.seasonSlotId, problem }, 'Refused a root admin\'s Season bracket seats');
      throw new SportEventError(problem.message, problem.code, 422);
    }
    const teams: BracketSeatTeam[] = changes.map((change) => ({ seatId: change.seatId, participantId: change.participantId }));
    const seats = withSeatTeams(data.seats, teams);
    const event = data.event;
    if (event === null) {
      await this.deps.seats.setTeams(teams);
    } else {
      const field = await this.deps.field.findBySportEvent(event.id);
      const seated = new Set(seats.flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId])));
      const unseated = new Set(data.seats.flatMap((seat) => (seat.participantId === null || seated.has(seat.participantId) ? [] : [seat.participantId])));
      await this.deps.seats.setTeams(teams, fieldSeedsOf(seats, field, unseated));
      const eventSeats = await this.deps.seats.findForEvent(event.id);
      const empty = eventSeats === null ? 0 : eventSeats.seats.filter((seat) => seat.participantId === null).length;
      await this.followEmptySeats({ id: event.id, sportLeagueId: data.sportLeagueId }, field.length > 0 ? empty : 0);
    }
    return seasonViewOf({ ...data, seats });
  }

  private async readSeasonSlot(seasonSlotId: string): Promise<SeasonSlotBracketSeats> {
    const data = await this.deps.seats.findForSeasonSlot(seasonSlotId);
    if (data === null) throw new SportEventError(`Season slot ${seasonSlotId} was not found.`, 'SEASON_SLOT_NOT_FOUND', 404);
    return data;
  }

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

function seasonViewOf(data: SeasonSlotBracketSeats): SeasonSlotSeats {
  const groupOrder = new Map(data.seedGroups.map((group, index) => [group.id, index]));
  const seats = data.seats
    .filter((seat) => seat.slotId === data.seasonSlotId)
    .sort((left, right) => (groupOrder.get(left.seedGroupId) ?? 0) - (groupOrder.get(right.seedGroupId) ?? 0) || left.seed - right.seed);
  const groupIds = new Set(seats.map((seat) => seat.seedGroupId));
  return {
    seasonSlotId: data.seasonSlotId,
    editable: data.event === null || data.event.isDraft,
    sportEventId: data.event?.id ?? null,
    groups: data.seedGroups.filter((group) => groupIds.has(group.id)).map((group) => ({ id: group.id, name: group.name })),
    teams: data.teams.map((team) => ({ participantId: team.participantId, name: team.name })),
    providerSeeds: data.providerSeeds,
    seats: seats.map((seat) => ({ id: seat.seatId, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, participantId: seat.participantId })),
  };
}
