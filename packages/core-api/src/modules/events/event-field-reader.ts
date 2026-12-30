/**
 * An event's field as the contests module and the emails read it (#1163, #1315, #3985): one read per
 * question, each answering only what its askers use, always read now. They write nothing, so they are
 * built with this alone. The events module's own screens read through `SportEventParticipantService`.
 */

import type { BracketTeam, FieldReadEvent, PickedFieldRow, RoundProgressRow, ScoringFieldRow, SportEventParticipantRepository, SportEventParticipantView, SportEventRepository, SportEventMatchFormats } from '@poolmaster/shared/db';
import { eventPlaysField } from '@poolmaster/shared/domain';
import { BatchedRead, batchedByKey } from '../../core/batched-read';
import { SportEventError } from './errors';
import { OWN_TEAM_SET, type EventSetSlotReads } from './event-set-slot-reader';

/** The event as a field read takes it (#2227): whether it plays FIELD is read from its slot definitions. */
export function fieldReadEventOf(event: SportEventMatchFormats): FieldReadEvent {
  return { sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: eventPlaysField(event) };
}

/** What settling a contest reads of an event's field: who scored what, or a bracket's teams. No price, tier or screen's row. */
export interface SettlementFieldReads {
  /**
   * The event's field as scoring reads it, in seed order: standing, own FIELD results and whether
   * each row is still in. Settlement ranks a roster contest from it, and a leaderboard its events
   * that are scored and not shown. 404 EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: the event a leaderboard shows (use `leaderboardField`), a player-pick contest (use
   * `scoringPlayers`), a bracket (use `bracketTeams`), or the last finished round (use `roundProgress`).
   */
  scoringField(sportEventId: string): Promise<ScoringFieldRow[]>;
  /**
   * The event's players as a contest picking players scores them (#2030); their Game scores are read
   * apart. None for an event with no player rows.
   *
   * Don't use for: the players a leaderboard shows with their tiers (use `leaderboardPlayers`), or an
   * event's teams (use `scoringField`).
   */
  scoringPlayers(sportEventId: string): Promise<ScoringFieldRow[]>;
  /**
   * The teams of the event's bracket: name, seed and status, by seed. What a bracket contest's picks
   * are scored against, live and at settlement. None for an event with no field.
   *
   * Don't use for: a roster contest on a bracket event, which scores its field (use `scoringField`).
   */
  bracketTeams(sportEventId: string): Promise<BracketTeam[]>;
}

/** What a contest's leaderboard reads of an event's field: what settling reads, and the rows of the event it shows. */
export interface LeaderboardFieldReads extends SettlementFieldReads {
  /**
   * The whole field rows of the event a roster leaderboard shows, in seed order: the board lists each
   * row with its price or tier, standing and rounds. 404 EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: an event scored and not shown, or settlement (use `scoringField`).
   */
  leaderboardField(sportEventId: string): Promise<SportEventParticipantView[]>;
  /**
   * The player rows of the event a player-pick contest's leaderboard shows (#2030), each valued in the
   * player set of the first of `coveredSeasonSlotIds` holding one, the set the contest picks from. 404
   * EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: settlement, which reads no tier (use `scoringPlayers`), or an event's teams (use
   * `leaderboardField`).
   */
  leaderboardPlayers(sportEventId: string, coveredSeasonSlotIds: readonly string[]): Promise<SportEventParticipantView[]>;
  /**
   * These same reads for one fan-out over many contests' leaderboards (#1315): the fields asked for
   * together are read together, in the same few statements however many events. Build one for a
   * fan-out and let it go with it.
   *
   * Don't use for: one contest's leaderboard, or settling one (use the reads themselves).
   */
  batchedForLeaderboards(): LeaderboardFieldReads;
}

/** What an entry's opened leaderboard row reads of an event's field once the shown slot has settled (#4096): its own picks' rows, and what explaining their scores needs of the rest. */
export interface PickedRowReads extends Pick<SettlementFieldReads, 'bracketTeams'> {
  /**
   * The named rows of the event, an entry's picks there, each with its place and its own result
   * lines: a golfer's rounds, a runner's race. 404 EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: a leaderboard or a settle, which read the whole field (use `leaderboardField`,
   * `scoringField`), or the picks' scores, which a settlement saved.
   */
  pickedRows(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<PickedFieldRow[]>;
  /**
   * The highest round any of the event's field has started, 0 before the first: what tells which
   * rounds a picked golfer did not play.
   *
   * Don't use for: the last finished round (use `EventFieldReader.roundProgress`).
   */
  highestStartedRound(sportEventId: string): Promise<number>;
}

export interface EventFieldReaderDeps {
  /** The event's tier-set slot, whose set the shown field is valued in (#2044). */
  setSlots: Pick<EventSetSlotReads, 'findContestSetSlots'>;
  sportEvents: Pick<SportEventRepository, 'findWithMatchFormats' | 'findAllWithMatchFormats'>;
  field: Pick<SportEventParticipantRepository, 'findBracketTeams' | 'findFieldsForEvents' | 'findHighestStartedRound' | 'findPickedRows' | 'findPlayerFieldForEvent' | 'findRoundProgress' | 'findScoringFields' | 'findScoringPlayers'>;
}

export class EventFieldReader implements LeaderboardFieldReads, PickedRowReads {
  constructor(private readonly deps: EventFieldReaderDeps) {}

  async leaderboardField(sportEventId: string): Promise<SportEventParticipantView[]> {
    const [event, slots] = await Promise.all([this.eventToRead(sportEventId), this.deps.setSlots.findContestSetSlots([sportEventId], OWN_TEAM_SET)]);
    return this.shownFields([event], slots);
  }

  async leaderboardPlayers(sportEventId: string, coveredSeasonSlotIds: readonly string[]): Promise<SportEventParticipantView[]> {
    return this.deps.field.findPlayerFieldForEvent(await this.eventToRead(sportEventId), coveredSeasonSlotIds);
  }

  async scoringField(sportEventId: string): Promise<ScoringFieldRow[]> {
    return this.deps.field.findScoringFields([await this.eventToRead(sportEventId)]);
  }

  scoringPlayers(sportEventId: string): Promise<ScoringFieldRow[]> {
    return this.deps.field.findScoringPlayers(sportEventId);
  }

  bracketTeams(sportEventId: string): Promise<BracketTeam[]> {
    return this.deps.field.findBracketTeams([sportEventId]);
  }

  async pickedRows(sportEventId: string, sportEventParticipantIds: readonly string[]): Promise<PickedFieldRow[]> {
    return this.deps.field.findPickedRows(await this.eventToRead(sportEventId), sportEventParticipantIds);
  }

  highestStartedRound(sportEventId: string): Promise<number> {
    return this.deps.field.findHighestStartedRound(sportEventId);
  }

  /**
   * How far each row of the event's field has played, round by round: what a standings email tells
   * the last finished round by. 404 EVENT_NOT_FOUND for an unknown event.
   *
   * Don't use for: scores or places (use `scoringField`).
   */
  async roundProgress(sportEventId: string): Promise<RoundProgressRow[]> {
    return this.deps.field.findRoundProgress(await this.eventToRead(sportEventId));
  }

  batchedForLeaderboards(): LeaderboardFieldReads {
    const shown = this.batchedByEvent(async (events) => {
      const slots = await this.deps.setSlots.findContestSetSlots(events.map((event) => event.sportEventId), OWN_TEAM_SET);
      return this.shownFields(events, slots);
    });
    const scored = this.batchedByEvent((events) => this.deps.field.findScoringFields(events));
    const teams = batchedByKey((sportEventIds) => this.deps.field.findBracketTeams(sportEventIds), (team) => team.sportEventId);
    const reads: LeaderboardFieldReads = {
      leaderboardField: (sportEventId) => shown.load(sportEventId),
      scoringField: (sportEventId) => scored.load(sportEventId),
      bracketTeams: (sportEventId) => teams.load(sportEventId),
      // A contest picks from one event's players, so there is nothing to batch.
      leaderboardPlayers: (sportEventId, coveredSeasonSlotIds) => this.leaderboardPlayers(sportEventId, coveredSeasonSlotIds),
      scoringPlayers: (sportEventId) => this.scoringPlayers(sportEventId),
      batchedForLeaderboards: () => reads,
    };
    return reads;
  }

  /** The events' shown fields, each valued in its set slot's set. */
  private shownFields(events: readonly FieldReadEvent[], slots: ReadonlyMap<string, { id: string }>): Promise<SportEventParticipantView[]> {
    return this.deps.field.findFieldsForEvents(events, new Map([...slots].map(([sportEventId, slot]) => [sportEventId, slot.id])));
  }

  /** One read of the rows of every event asked for together, with their events; 404 EVENT_NOT_FOUND when one is unknown. */
  private batchedByEvent<Row extends { entry: { sportEventId: string } }>(readRows: (events: readonly FieldReadEvent[]) => Promise<Row[]>): BatchedRead<string, Row[]> {
    return new BatchedRead(async (sportEventIds) => {
      const events = new Map((await this.deps.sportEvents.findAllWithMatchFormats([...new Set(sportEventIds)])).map((event) => [event.id, event]));
      const missing = sportEventIds.find((sportEventId) => !events.has(sportEventId));
      if (missing !== undefined) throw eventNotFound(missing);
      const rows = await readRows([...events.values()].map(fieldReadEventOf));
      return sportEventIds.map((sportEventId) => rows.filter((row) => row.entry.sportEventId === sportEventId));
    });
  }

  private async eventToRead(sportEventId: string): Promise<FieldReadEvent> {
    const event = await this.deps.sportEvents.findWithMatchFormats(sportEventId);
    if (!event) throw eventNotFound(sportEventId);
    return fieldReadEventOf(event);
  }
}

function eventNotFound(sportEventId: string): SportEventError {
  return new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
}
