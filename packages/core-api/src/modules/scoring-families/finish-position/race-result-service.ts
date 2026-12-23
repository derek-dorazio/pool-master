/**
 * RaceResultService — the finishing order of an event of the finish-position family (#622), as
 * its feed sends it (#2045, `persistSessionUpdatesForSportEvent`). The server stores each value
 * exactly as sent and derives none of them. A test event's order comes the same way, from its
 * loaded documents (#3290).
 *
 * Each session the event's league plays (`playedSessionsOf`) is its Round (`sessionRounds`): one
 * FIELD Match whose one Game holds a side per runner, official once that Game is COMPLETED. The
 * runners resolve to the field through their provider mappings, and a race the feed reports as it
 * is already stored writes nothing. A write also writes each runner's core standing, its place in
 * the event (1 the winner, a dead heat sharing a place), so every reader of the event's standings
 * sees the finishing order.
 */
import { AdminOverrideLockScope, type ProviderCode,
  GameSideStatus,
  MatchStatus,
  type GameSideStatus as GameSideStatusValue,
  sessionRounds,
  SyncWriteSubject } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import { EventWrite, type EventChange } from '../../events/event-derivations';
import type {
  ScopeLocks,
  FieldGameRepository,
  FieldGameWrite,
  FieldSideWrite,
  FieldStandingWrite,
  SportEventParticipantRepository,
  SportEventRoundRepository,
  SportLeagueSeasonRepository,
  ParticipantProviderMappingRepository,
} from '@poolmaster/shared/db';
import type { RaceSessionUpdate } from '@poolmaster/shared/dto';
import { displayPlace, standingStatusForResult } from './race-order';
import type { SettledSlotCorrections } from '../settled-slot-corrections';
import { DomainEventType } from '../../domain-events';
import { emptySyncWriteDiagnostics, summarizeSyncWriteRows, type SyncWriteDiagnostics, type SyncWriteDetailRow } from '../../ingestion/core/sync-write-diagnostics';

/** What a feed write of race results did, for the sync run (#2045). */
export interface RaceSessionPersistenceResult {
  updatesReturned: number;
  updatesPersisted: number;
  /** The event's change when the write moved the race's Game (#3111): the publisher derives it. */
  changed: readonly EventChange[];
  updatesSkipped: number;
  writeDiagnostics: SyncWriteDiagnostics;
  /** The feed's runner ids no participant is mapped to: skipped, and raised as findings by the publisher. */
  unmappedExternalIds: readonly string[];
}

export interface RaceResultServiceDeps {
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  /** The runners' provider mappings, which resolve the feed's runners (#2045). */
  mappings: Pick<ParticipantProviderMappingRepository, 'findByProviderExternalIds'>;
  /** The event's Rounds, which the feed's sessions are written to (#2045). */
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  /** The session types the event's league plays as Rounds: its session type provider mappings. */
  sessionTypes: Pick<SportLeagueSeasonRepository, 'findEventPlayedSessions'>;
  /** The race's FIELD Game: its side results and status (#2008). */
  fieldGames: Pick<FieldGameRepository, 'findResults' | 'findStandings' | 'applyResults'>;
  /**
   * The event's lock (#3113), taken before its first result write, so two writers of one event's
   * results come one after the other and each gives it its own results version.
   */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** Raises a finishing order changed in a slot that has settled, for a root admin (18.B). */
  settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** Owns a finish-position event's results, stored as the feed sends them; derives no place. */
export class RaceResultService {
  constructor(private readonly deps: RaceResultServiceDeps) {}

  /**
   * The feed's results for the event (#2045): each session its league plays (`findEventPlayedSessions`) is the Round
   * `sessionRounds` numbers it, and a session for a Round the event does not have is skipped. Each
   * runner is resolved through its provider mapping to the event's field: one with no mapping is
   * skipped and answered in `unmappedExternalIds`, one mapped but not on the field is skipped and
   * logged. A race is official when the feed marks its session final. A session whose results are
   * stored as the feed reports them writes nothing, so a sync that finds no change rebuilds no
   * leaderboard.
   */
  async persistSessionUpdatesForSportEvent(
    sportEventId: string,
    sessions: readonly RaceSessionUpdate[],
    providerCode: ProviderCode,
  ): Promise<RaceSessionPersistenceResult> {
    const playedSessions = await this.deps.sessionTypes.findEventPlayedSessions(sportEventId);
    const played = sessionRounds(sessions.map((session) => ({ ...session, startsAt: session.startsAt === null ? null : new Date(session.startsAt) })), playedSessions);
    const updatesReturned = sessions.reduce((total, session) => total + session.runners.length, 0);
    if (played.length === 0) {
      return { updatesReturned, updatesPersisted: 0, updatesSkipped: updatesReturned, writeDiagnostics: emptySyncWriteDiagnostics(), unmappedExternalIds: [], changed: [] };
    }
    const externalIds = [...new Set(played.flatMap(({ session }) => session.runners.map((runner) => runner.participantExternalId)))];
    const [eventRounds, mappings, field, stored] = await Promise.all([
      this.deps.rounds.findBySportEvent(sportEventId),
      this.deps.mappings.findByProviderExternalIds(providerCode, { sportEventId }, externalIds),
      this.deps.field.findBySportEvent(sportEventId),
      this.deps.fieldGames.findResults(sportEventId),
    ]);
    const roundNumbers = new Set(eventRounds.map((round) => round.roundNumber));
    const participantIdByExternalId = new Map(mappings.map((mapping) => [mapping.externalId, mapping.participantId]));
    const entryIdByParticipantId = new Map(field.map((entry) => [entry.participantId, entry.id]));
    const unmapped = new Set<string>();
    const offField = new Set<string>();
    let skipped = sessions.filter((session) => !played.some((round) => round.session.providerSessionId === session.providerSessionId))
      .reduce((total, session) => total + session.runners.length, 0);
    const rows: SyncWriteDetailRow[] = [];
    const games: FieldGameWrite[] = [];
    const changedRoundNumbers = new Set<number>();
    let standings: FieldStandingWrite[] = [];
    const asOf = this.deps.now();
    for (const { roundNumber, session } of played) {
      if (!roundNumbers.has(roundNumber)) {
        this.deps.logger?.warn({ action: 'liveScore.race.unscheduledRoundSkipped', data: { sportEventId, roundNumber, providerSessionId: session.providerSessionId } }, 'Skipping a race session for a round the event does not have');
        skipped += session.runners.length;
        continue;
      }
      const finishes: RaceFinish[] = [];
      for (const runner of session.runners) {
        const participantId = participantIdByExternalId.get(runner.participantExternalId);
        const sportEventParticipantId = participantId === undefined ? undefined : entryIdByParticipantId.get(participantId);
        if (participantId === undefined) unmapped.add(runner.participantExternalId);
        else if (sportEventParticipantId === undefined) offField.add(runner.participantExternalId);
        if (sportEventParticipantId === undefined) {
          skipped += 1;
          continue;
        }
        finishes.push({ sportEventParticipantId, status: runner.status, position: runner.status === GameSideStatus.FINISHED ? runner.position : null });
      }
      const sides: FieldSideWrite[] = finishes.map((finish) => ({ ...finish, startPosition: null, score: null, scoreToPar: null, periodsCompleted: null }));
      const before = new Map(stored.filter((result) => result.roundNumber === roundNumber).map((result) => [result.sportEventParticipantId, result]));
      const status = session.isOfficial ? MatchStatus.COMPLETED : MatchStatus.IN_PROGRESS;
      const unchanged = sides.every((side) => {
        const result = before.get(side.sportEventParticipantId);
        return result !== undefined && result.status === side.status && result.position === side.position && result.gameStatus === status;
      });
      for (const side of sides) {
        rows.push({
          id: `race-result:${side.sportEventParticipantId}:${String(roundNumber)}`,
          entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_SIDE_RESULT,
          disposition: unchanged ? 'UNCHANGED' : before.has(side.sportEventParticipantId) ? 'UPDATED' : 'CREATED',
          after: { status: side.status, position: side.position },
        });
      }
      if (unchanged) continue;
      changedRoundNumbers.add(roundNumber);
      games.push({ roundNumber, status, completedAt: session.isOfficial ? asOf : null, sides });
      // The event's standing is its last played session's finishing order: sessions run in start
      // order, so a weekend playing the sprint and the race stands on the race.
      const places = finishingPlaces(finishes.map((finish) => ({ resultStatus: finish.status, finishPosition: finish.position })));
      standings = finishes.map((side) => ({
        sportEventParticipantId: side.sportEventParticipantId,
        position: side.position,
        displayPosition: side.position === null ? null : displayPlace(side.position, places),
        status: standingStatusForResult(side.status),
        asOf,
        total: null,
        scoreToPar: null,
      }));
    }
    if (unmapped.size > 0 || offField.size > 0) {
      this.deps.logger?.warn(
        { action: 'liveScore.race.runnersSkipped', data: { providerCode, sportEventId, unmapped: [...unmapped], notOnField: [...offField] } },
        'Skipping race results for runners with no mapping, or not on the event\'s field',
      );
    }
    if (games.length > 0) {
      // The batch's unit of work holds the event's lock from here (#3113), before its first write,
      // and the results step gives the event its new results version when the batch derives.
      await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
      // A session changed in a slot that has settled leaves its contests' standings behind: raised
      // before the write (SettledSlotCorrections says why).
      await this.deps.settledSlots.raiseIfSettled(sportEventId, eventRounds.filter((round) => changedRoundNumbers.has(round.roundNumber)).map((round) => round.slot.seasonSlotId));
      // A Game's status moved with its results: the publisher derives the slot's status after the
      // batch (#3111), so a race the feed calls final completes its slot.
      await this.deps.fieldGames.applyResults(sportEventId, { games, standings, standingsBefore: await this.deps.fieldGames.findStandings(sportEventId), jobs: [], writtenAt: asOf });
    }
    return {
      updatesReturned,
      updatesPersisted: games.reduce((total, game) => total + game.sides.length, 0),
      updatesSkipped: skipped,
      writeDiagnostics: summarizeSyncWriteRows(rows),
      unmappedExternalIds: [...unmapped],
      changed: games.length > 0 ? [{ sportEventId, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] }] : [],
    };
  }

}

/** The places of every finisher that has one. */
function finishingPlaces(results: Iterable<{ resultStatus: GameSideStatusValue; finishPosition: number | null }>): number[] {
  return [...results].flatMap((result) => (
    result.resultStatus === GameSideStatus.FINISHED && result.finishPosition !== null ? [result.finishPosition] : []
  ));
}

/** A runner's place in one feed session, on the event's field. */
interface RaceFinish {
  sportEventParticipantId: string;
  status: GameSideStatusValue;
  position: number | null;
}

