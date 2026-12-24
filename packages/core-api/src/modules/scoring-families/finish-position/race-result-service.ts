/**
 * RaceResultService — the admin's finishing order for an event of the finish-position family
 * (#622). The results-entry counterpart of the golf score corrections: an admin enters every
 * runner's place and status, the server stores each value exactly as sent and derives none of
 * them (the score-correction pattern of #116), and refuses an order it cannot store whole.
 *
 * A race is one FIELD Match in the event's first round (#2008): each runner's result is its side
 * result in the race's Game, and the race is official once that Game is COMPLETED. Rows resolve
 * against the event's field with the shared participant-row resolver, by id or feed id, as the
 * golf scores do. Runners not named keep what is stored, so a
 * stewards' change is a one-row correction. The race is official as a whole: the official flag
 * sent is set on every result of the race.
 *
 * An apply also writes each runner's core standing, its place in the event (1 the winner, a dead
 * heat sharing a place), so every reader of the event's standings sees the finishing order.
 *
 * The feed's results (#2045, `persistSessionUpdatesForSportEvent`) take the same write: each
 * session its league plays (`playedSessionsOf`) is its Round (`sessionRounds`), its runners resolved to
 * the field through their provider mappings, and a race the feed reports as it is already stored
 * writes nothing.
 *
 * A runner's result is a fact a root admin may correct over the feed (#3284, RACE_RESULT;
 * rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*): the feed's
 * write decides each runner a standing override is on with `decideAutoWrite`, under the event's
 * lock, and a runner the decision keeps is left out of the write, its stored result standing in the
 * event's standing. The admin's own write of one runner is `correctResult`.
 */
import { AdminOverrideLockScope, type ProviderCode,
  AdminOverrideFact,
  type AdminOverrideSyncEffect,
  type EnterableFactsWrite,
  type FactSource,
  type StandingAdminOverride,
  unheldFactsWriteOf,
  RaceResultChange,
  RaceResultOrderError,
  RaceResultRowError,
  GameSideStatus,
  MatchStatus,
  ParticipantStandingStatus,
  type GameSideStatus as GameSideStatusValue,
  type SportEvent,
  isInField,
  sessionRounds,
  itemAt,
  SyncWriteSubject } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import { EventWrite, type EventChange, type EventDerivations } from '../../events/event-derivations';
import type {
  AdminOverrideRepository,
  ParticipantRepository,
  ScopeLocks,
  FieldGameRepository,
  FieldGameWrite,
  FieldSideResult,
  FieldSideWrite,
  FieldStandingWrite,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundRepository,
  SportLeagueSeasonRepository,
  ParticipantProviderMappingRepository,
} from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { RaceSessionUpdate } from '@poolmaster/shared/dto';
import {
  matchAmong,
  feedIdsOfCandidates,
  resolveParticipantRow,
  type ParticipantRowIdentifiers,
  type ParticipantRowResolution,
} from '../../sport-catalog/participant-row-resolver';
import { displayPlace, placesFormFinishingOrder, standingStatusForResult } from './race-order';
import type { ScoringFamilyEvent } from '../scoring-family-module';
import type { SettledSlotCorrections, SettledSlotsAsked } from '../settled-slot-corrections';
import { DomainEventType } from '../../domain-events';
import { emptySyncWriteDiagnostics, mergeSyncWriteDiagnostics, OVERRIDE_DISPOSITIONS, summarizeSyncWriteRows, type SyncWriteDiagnostics, type SyncWriteDetailRow } from '../../ingestion/core/sync-write-diagnostics';
import { ADMIN_OVERRIDE_FACT_POLICIES, type RaceResult as RaceResultFact } from '../../admin-overrides/fact-policies';
import { AutoWriteDecision, decideAutoWrite, type AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import { standingOverridesToWrite } from '../../admin-overrides/scope-locks';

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
  /** The root admin overrides of runners' results the write met and flags (#3284): the publisher raises or bumps each one's finding. */
  overrideFlags: readonly AdminOverrideFlagRaise[];
  /** The overrides of runners' results the write closed: the publisher resolves each one's open finding. */
  closedOverrideIds: readonly string[];
}

export class RaceResultError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'RaceResultError';
  }
}

/** One runner's result as sent: who it names, and every value. */
export interface RaceResultRowInput extends ParticipantRowIdentifiers {
  resultStatus: GameSideStatusValue;
  finishPosition: number | null;
  startPosition: number | null;
}

export interface RaceResultInput {
  isOfficial: boolean;
  rows: readonly RaceResultRowInput[];
}

export interface RaceResultValues {
  resultStatus: GameSideStatusValue;
  finishPosition: number | null;
  startPosition: number | null;
  isOfficial: boolean;
}

export interface RaceResultPreviewRow {
  row: RaceResultRowInput;
  resolution: ParticipantRowResolution;
  sportEventParticipantId: string | null;
  participantName: string | null;
  rowError: RaceResultRowError | null;
  /** Null when the row cannot be applied. */
  change: RaceResultChange | null;
  before: RaceResultValues | null;
  after: RaceResultValues;
}

export interface RaceResultPreview {
  rows: RaceResultPreviewRow[];
  orderErrors: RaceResultOrderError[];
}

export interface RaceResultServiceDeps {
  events: Pick<SportEventRepository, 'findById'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvent'>;
  participants: Pick<ParticipantRepository, 'findByIds'>;
  /** The participants' provider mappings, read when an upload row names a feed id (#2040) and for the feed's runners (#2045). */
  mappings: Pick<ParticipantProviderMappingRepository, 'findByParticipantIds' | 'findByProviderExternalIds'>;
  /** The event's Rounds, which the feed's sessions are written to (#2045). */
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
  /** The session types the event's league plays as Rounds: its session type provider mappings. */
  sessionTypes: Pick<SportLeagueSeasonRepository, 'findEventPlayedSessions'>;
  /** The race's FIELD Game: its side results and status (#2008). */
  fieldGames: Pick<FieldGameRepository, 'findResults' | 'findResultsOfGames' | 'findStandings' | 'applyResults'>;
  /** The standing overrides of the runners' results a feed write meets (#3284): read once per write, under the event's lock. */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  /**
   * Whether an event of this sport keeps race results, by its sport's scoring family. Any other
   * event is refused rather than given rows its leaderboard never reads.
   */
  storesRaceResults: (event: ScoringFamilyEvent) => boolean;
  /**
   * The event's lock (#3113), taken before its first result write, so two writers of one event's
   * results come one after the other and each gives it its own results version.
   */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** Raises a finishing order changed in a slot that has settled, for a root admin (18.B). */
  settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled'>;
  /**
   * Writes the event's derived facts in the same unit of work as an admin's results (#3111). The
   * feed's sessions derive once per batch in the score publisher instead.
   */
  derivations: Pick<EventDerivations, 'afterWrite'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** Owns a finish-position event's results, stored as entered; derives no place. */
export class RaceResultService {
  constructor(private readonly deps: RaceResultServiceDeps) {}

  /** Dry run: resolves every row against the field and reports what applying would do. Writes nothing. */
  async previewResults(sportEventId: string, input: RaceResultInput): Promise<RaceResultPreview> {
    await this.requireRaceScoredEvent(sportEventId);
    const [field, stored] = await Promise.all([
      this.deps.field.findBySportEvent(sportEventId),
      this.deps.fieldGames.findResults(sportEventId).then(raceResultsOf),
    ]);
    const participants = await this.deps.participants.findByIds(field.map((entry) => entry.participantId));
    const entryIdByParticipantId = new Map(field.map((entry) => [entry.participantId, entry.id]));
    const storedByEntry = new Map(stored.map((result) => [result.sportEventParticipantId, result]));
    const feedIds = await feedIdsOfCandidates(input.rows, participants, this.deps.mappings);
    const resolved = await Promise.all(input.rows.map((row) => resolveParticipantRow(row, matchAmong(participants, feedIds))));

    const rowCountByEntry = new Map<string, number>();
    for (const result of resolved) {
      const entryId = result.participant ? entryIdByParticipantId.get(result.participant.id) : undefined;
      if (entryId) rowCountByEntry.set(entryId, (rowCountByEntry.get(entryId) ?? 0) + 1);
    }

    const rows = input.rows.map((row, index): RaceResultPreviewRow => {
      const { resolution, participant } = itemAt(resolved, index, 'resolved row');
      const after: RaceResultValues = {
        resultStatus: row.resultStatus,
        finishPosition: row.finishPosition,
        startPosition: row.startPosition,
        isOfficial: input.isOfficial,
      };
      const sportEventParticipantId = participant ? entryIdByParticipantId.get(participant.id) ?? null : null;
      if (resolution !== 'MATCHED' || !participant || !sportEventParticipantId) {
        return {
          row,
          resolution: resolution === 'MATCHED' ? 'UNRESOLVED' : resolution,
          sportEventParticipantId: null,
          participantName: null,
          rowError: null,
          change: null,
          before: null,
          after,
        };
      }
      const existing = storedByEntry.get(sportEventParticipantId);
      const before = existing ? raceResultValues(existing) : null;
      const rowError = raceResultRowError(row, input.isOfficial, rowCountByEntry.get(sportEventParticipantId) ?? 0);
      return {
        row,
        resolution,
        sportEventParticipantId,
        participantName: participant.name,
        rowError,
        change: rowError ? null : !before ? RaceResultChange.CREATE : raceResultValuesEqual(before, after) ? RaceResultChange.UNCHANGED : RaceResultChange.UPDATE,
        before,
        after,
      };
    });

    // The race as it would stand: what is stored for runners not named, and the applicable rows.
    const applicable = new Map(rows.flatMap((row) => (
      row.change !== null && row.sportEventParticipantId !== null ? [[row.sportEventParticipantId, row.after] as const] : []
    )));
    const merged = new Map<string, RaceResultValues>(stored.map((result) => [result.sportEventParticipantId, raceResultValues(result)]));
    for (const [entryId, values] of applicable) merged.set(entryId, values);

    const orderErrors: RaceResultOrderError[] = [];
    if (!placesFormFinishingOrder(finishingPlaces(merged.values()))) {
      orderErrors.push(RaceResultOrderError.POSITIONS_INVALID);
    }
    // An official result leaves no active runner without one, and no finisher without a place.
    if (input.isOfficial && (
      field.some((entry) => isInField(entry) && !merged.has(entry.id))
      || [...merged.values()].some((values) => values.resultStatus === GameSideStatus.FINISHED && values.finishPosition === null)
    )) {
      orderErrors.push(RaceResultOrderError.FIELD_INCOMPLETE);
    }
    return { rows, orderErrors };
  }

  /**
   * Applies a previewed order, all or none. 422 RACE_RESULT_ROWS_INVALID when a row does not
   * resolve to one runner or carries a row error; 422 RACE_RESULT_POSITIONS_INVALID when the places
   * do not form a finishing order; 422 RACE_RESULT_FIELD_INCOMPLETE when an official result leaves
   * an active runner, or a finisher's place, unentered.
   */
  async applyResults(sportEventId: string, input: RaceResultInput): Promise<void> {
    // The event's lock before the results the write is decided on are read (#3113): two writers
    // of one event's results come one after the other, each with its own results version.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const preview = await this.previewResults(sportEventId, input);
    const invalid = preview.rows.filter((row) => row.change === null || row.sportEventParticipantId === null);
    if (invalid.length > 0) {
      this.deps.logger?.warn({ sportEventId, invalidRows: invalid.length }, 'Refused a race result with rows that do not resolve or carry a row error');
      throw new RaceResultError(
        `${invalid.length} race result row(s) do not resolve to one runner on the field, or carry a row error.`,
        'RACE_RESULT_ROWS_INVALID',
        422,
      );
    }
    if (preview.orderErrors.includes(RaceResultOrderError.POSITIONS_INVALID)) {
      this.deps.logger?.warn({ sportEventId }, 'Refused a race result whose places do not form a finishing order');
      throw new RaceResultError(
        'The finishing places do not form a finishing order: they run 1, 2, 3 ..., and only a dead heat repeats a place, skipping the next (1, 2, 2, 4).',
        'RACE_RESULT_POSITIONS_INVALID',
        422,
      );
    }
    if (preview.orderErrors.includes(RaceResultOrderError.FIELD_INCOMPLETE)) {
      this.deps.logger?.warn({ sportEventId }, 'Refused an official race result that leaves runners without a result');
      throw new RaceResultError(
        'An official result needs a result for every active runner on the field, and a place for every finisher.',
        'RACE_RESULT_FIELD_INCOMPLETE',
        422,
      );
    }

    const sides: FieldSideWrite[] = preview.rows.map((row) => ({
      sportEventParticipantId: row.sportEventParticipantId as string,
      status: row.row.resultStatus,
      position: row.row.finishPosition,
      startPosition: row.row.startPosition,
      score: null,
      scoreToPar: null,
      periodsCompleted: null,
    }));
    const changes = preview.rows.some((row) => row.change !== RaceResultChange.UNCHANGED);
    const status = input.isOfficial ? MatchStatus.COMPLETED : MatchStatus.IN_PROGRESS;
    const storedResults = await this.deps.fieldGames.findResults(sportEventId);
    const stored = raceResultsOf(storedResults);
    // A race called official, or no longer, moves its Game's status though no runner's row changes.
    const moves = changes || storedResults.some((result) => result.gameStatus !== status);
    const merged = new Map<string, Pick<RaceResultValues, 'resultStatus' | 'finishPosition'>>(
      stored.map((result) => [result.sportEventParticipantId, raceResultValues(result)]),
    );
    for (const row of preview.rows) merged.set(row.sportEventParticipantId as string, { resultStatus: row.row.resultStatus, finishPosition: row.row.finishPosition });
    const places = finishingPlaces(merged.values());
    const asOf = this.deps.now();
    const standings: FieldStandingWrite[] = [...merged].map(([sportEventParticipantId, result]) => ({
      sportEventParticipantId,
      position: result.finishPosition,
      displayPosition: result.finishPosition === null ? null : displayPlace(result.finishPosition, places),
      status: standingStatusForResult(result.resultStatus),
      asOf,
      total: null,
      scoreToPar: null,
    }));

    // A finishing order changed in a slot that has settled leaves its contests' standings behind:
    // raised before the write (SettledSlotCorrections says why).
    if (changes) {
      const race = (await this.deps.rounds.findBySportEvent(sportEventId)).filter((round) => round.roundNumber === RACE_ROUND_NUMBER);
      await this.deps.settledSlots.raiseIfSettled(sportEventId, race.map((round) => round.slot.seasonSlotId));
    }

    await this.deps.fieldGames.applyResults(sportEventId, {
      games: [{ roundNumber: RACE_ROUND_NUMBER, status, completedAt: input.isOfficial ? asOf : null, sides }],
      standings,
      // Read under the event's lock, taken above: what each standing's rewrite keeps.
      standingsBefore: await this.deps.fieldGames.findStandings(sportEventId),
      jobs: [],
      writtenAt: asOf,
    });
    // The same finishing order sent again changes no result: the event keeps its results version.
    await this.deps.derivations.afterWrite([sportEventId], moves ? [EventWrite.MATCH_STATUS_MOVED] : [], [], moves ? [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] : []);
    this.deps.logger?.info({
      sportEventId,
      rows: sides.length,
      isOfficial: input.isOfficial,
    }, 'Applied a race result');
  }

  /**
   * How many of a batch's runners finish differently from the stored results (#3798), for a batch
   * the publisher refuses (an event past its correction window, every Game of it decided): each
   * runner of a session the event plays, placed on its field as the writer places it
   * (`finishesOf`), by the writer's own comparison (`finishDiffers`). It writes nothing. Five
   * statements: the league's played sessions, then the event's rounds, the runners' mappings, its
   * field and its stored results.
   */
  async countFinishesDiffering(sportEventId: string, sessions: readonly RaceSessionUpdate[], providerCode: ProviderCode): Promise<number> {
    const playedSessions = await this.deps.sessionTypes.findEventPlayedSessions(sportEventId);
    const played = sessionRounds(sessions.map((session) => ({ ...session, startsAt: session.startsAt === null ? null : new Date(session.startsAt) })), playedSessions);
    if (played.length === 0) return 0;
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
    return played.filter(({ roundNumber }) => roundNumbers.has(roundNumber)).reduce((count, { roundNumber, session }) => {
      const before = new Map(stored.filter((result) => result.roundNumber === roundNumber).map((result) => [result.sportEventParticipantId, result]));
      return count + finishesOf(session, participantIdByExternalId, entryIdByParticipantId).finishes
        .filter((finish) => finishDiffers(before.get(finish.sportEventParticipantId), finish)).length;
    }, 0);
  }

  /**
   * The feed's results for the event (#2045): each session its league plays (`findEventPlayedSessions`) is the Round
   * `sessionRounds` numbers it, and a session for a Round the event does not have is skipped. Each
   * runner is resolved through its provider mapping to the event's field: one with no mapping is
   * skipped and answered in `unmappedExternalIds`, one mapped but not on the field is skipped and
   * logged. A race is official when the feed marks its session final. A session whose results are
   * stored as the feed reports them writes nothing, so a sync that finds no change moves no
   * results version.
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
      return { updatesReturned, updatesPersisted: 0, updatesSkipped: updatesReturned, writeDiagnostics: emptySyncWriteDiagnostics(), unmappedExternalIds: [], changed: [], overrideFlags: [], closedOverrideIds: [] };
    }
    const externalIds = [...new Set(played.flatMap(({ session }) => session.runners.map((runner) => runner.participantExternalId)))];
    // The runners' standing overrides first, under the event's lock in the batch's unit of work
    // (#3501): no root admin's entry comes between this read, the stored results read next, and the write.
    const standingResults = await standingOverridesToWrite(this.deps.overrides, [AdminOverrideFact.RACE_RESULT], { sportEventId });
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
    const met: OverridesMet = { effects: [], flags: [], rows: [] };
    const asOf = this.deps.now();
    for (const { roundNumber, session } of played) {
      if (!roundNumbers.has(roundNumber)) {
        this.deps.logger?.warn({ action: 'liveScore.race.unscheduledRoundSkipped', data: { sportEventId, roundNumber, providerSessionId: session.providerSessionId } }, 'Skipping a race session for a round the event does not have');
        skipped += session.runners.length;
        continue;
      }
      const placed = finishesOf(session, participantIdByExternalId, entryIdByParticipantId);
      const { finishes } = placed;
      placed.unmapped.forEach((externalId) => unmapped.add(externalId));
      placed.offField.forEach((externalId) => offField.add(externalId));
      skipped += placed.unmapped.length + placed.offField.length;
      const before = new Map(stored.filter((result) => result.roundNumber === roundNumber).map((result) => [result.sportEventParticipantId, result]));
      // A runner a root admin's override stands on is decided against it: one the decision keeps
      // is left out of the write, and its stored result is what the event's standing ranks.
      const heldOut = decideOverriddenResults(finishes, before, standingResults, providerCode, met);
      const written = finishes.filter((finish) => !heldOut.has(finish.sportEventParticipantId));
      const ranked = finishes.map((finish) => {
        const kept = heldOut.has(finish.sportEventParticipantId) ? before.get(finish.sportEventParticipantId) : undefined;
        return kept === undefined || kept.status === null ? finish : { ...finish, status: kept.status, position: kept.position };
      });
      const sides: FieldSideWrite[] = written.map(({ sportEventParticipantId, status, position }) => ({ sportEventParticipantId, status, position, startPosition: null, score: null, scoreToPar: null, periodsCompleted: null }));
      const status = session.isOfficial ? MatchStatus.COMPLETED : MatchStatus.IN_PROGRESS;
      const gameUnchanged = [...before.values()].some((result) => result.gameStatus === status);
      const unchanged = (sides.length > 0 || gameUnchanged) && sides.every((side) => {
        const result = before.get(side.sportEventParticipantId);
        return result !== undefined && !finishDiffers(result, side) && result.gameStatus === status;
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
      const places = finishingPlaces(ranked.map((finish) => ({ resultStatus: finish.status, finishPosition: finish.position })));
      standings = ranked.map((side) => ({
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
    const enterableFacts: EnterableFactsWrite = { source: { kind: 'FEED', providerCode }, at: asOf, overrideEffects: met.effects };
    if (games.length === 0 && met.effects.length > 0) {
      // Only what the write did to standing overrides: a feed that now agrees closes one, a value it differs on again is recorded.
      await this.deps.fieldGames.applyResults(sportEventId, { games: [], standings: [], standingsBefore: [], jobs: [], writtenAt: asOf, enterableFacts });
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
      await this.deps.fieldGames.applyResults(sportEventId, { games, standings, standingsBefore: await this.deps.fieldGames.findStandings(sportEventId), jobs: [], writtenAt: asOf, enterableFacts });
    }
    return {
      updatesReturned,
      updatesPersisted: games.reduce((total, game) => total + game.sides.length, 0),
      updatesSkipped: skipped,
      writeDiagnostics: mergeSyncWriteDiagnostics([summarizeSyncWriteRows(rows), summarizeSyncWriteRows(met.rows)]),
      unmappedExternalIds: [...unmapped],
      changed: games.length > 0 ? [{ sportEventId, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] }] : [],
      overrideFlags: met.flags,
      closedOverrideIds: met.effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : [])),
    };
  }

  /**
   * A root admin's result for one runner, where an override of it is (#3284): the runner's side of
   * the session's FIELD Game, written in the admin's name with its round's Game left as it stands
   * (official or not). What the admin's entry and an override's actions write. A null result clears
   * it (the removal of a fill: the runner had none), keeping the side's row, which the override is
   * keyed by. A FEED source writes the feed's result a removed correction held out, as the feed's
   * (#3502). The event's standing is the finishing order of its latest session with results, as the
   * feed's write ranks it, so a correction of that session ranks the event again. 404
   * EVENT_PARTICIPANT_NOT_FOUND for a side the Game does not have. A root admin's entry passes the
   * change's settled slots it read under the event's lock (`settled`), which the write reads no
   * second time (#3731). Answers the runner's side result as written.
   */
  async correctResult(sportEventId: string, at: { gameId: string; sideNumber: number }, result: RaceResultFact | null, source: FactSource, when: Date, settled?: SettledSlotsAsked | null): Promise<{ sideResultId: string }> {
    await this.requireRaceScoredEvent(sportEventId);
    // The event's lock before the results the write is decided on are read (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const side = (await this.deps.fieldGames.findResultsOfGames([at.gameId])).find((each) => each.sideNumber === at.sideNumber);
    if (side === undefined) {
      throw new RaceResultError(`FIELD Game ${at.gameId} of sport event ${sportEventId} has no side ${String(at.sideNumber)}.`, 'EVENT_PARTICIPANT_NOT_FOUND', 404);
    }
    const stored = await this.deps.fieldGames.findResults(sportEventId);
    const write: FieldSideWrite = {
      sportEventParticipantId: side.sportEventParticipantId,
      status: result?.status ?? null,
      position: result === null || result.status !== GameSideStatus.FINISHED ? null : result.position,
      startPosition: side.startPosition,
      score: null,
      scoreToPar: null,
      periodsCompleted: null,
    };
    const inRound = stored.filter((each) => each.roundNumber === side.roundNumber).map((each) => (each.sideResultId === side.sideResultId ? { ...each, status: write.status, position: write.position } : each));
    const latestRound = Math.max(...stored.filter((each) => each.status !== null).map((each) => each.roundNumber), side.roundNumber);
    const places = finishingPlaces(inRound.flatMap((each) => (each.status === null ? [] : [{ resultStatus: each.status, finishPosition: each.position }])));
    // The session's standing is the event's only while it is the latest session with results. A
    // runner whose result is cleared (a removed fill) keeps their standing's row with no place, as
    // one still racing: the result it was ranked on is gone.
    const standings: FieldStandingWrite[] = side.roundNumber !== latestRound ? [] : inRound.flatMap((each) => {
      if (each.status !== null) {
        return [{
          sportEventParticipantId: each.sportEventParticipantId,
          position: each.position,
          displayPosition: each.position === null ? null : displayPlace(each.position, places),
          status: standingStatusForResult(each.status),
          asOf: when,
          total: null,
          scoreToPar: null,
        }];
      }
      return each.sideResultId !== side.sideResultId ? [] : [{
        sportEventParticipantId: each.sportEventParticipantId, position: null, displayPosition: null, status: ParticipantStandingStatus.ACTIVE, asOf: when, total: null, scoreToPar: null,
      }];
    });
    // A result changed in a slot that has settled leaves its contests' standings behind: raised before the write.
    await this.deps.settledSlots.raiseIfSettled(sportEventId, [side.seasonSlotId], [], settled ?? undefined);
    const enterableFacts: EnterableFactsWrite = unheldFactsWriteOf(source, when);
    const { sideResults } = await this.deps.fieldGames.applyResults(sportEventId, {
      games: [{ roundNumber: side.roundNumber, status: side.gameStatus, completedAt: side.gameCompletedAt, sides: [write] }],
      standings,
      // Read under the event's lock, as the session's other writes read them; none when no standing is rewritten.
      standingsBefore: standings.length === 0 ? [] : await this.deps.fieldGames.findStandings(sportEventId),
      jobs: [],
      writtenAt: when,
      enterableFacts,
    });
    // The result step gives the event its new results version (#3113); the runner's result sent
    // again as it stands changes no result, and the event keeps its version.
    const moved = side.status !== write.status || side.position !== write.position;
    await this.deps.derivations.afterWrite([sportEventId], moved ? [EventWrite.MATCH_STATUS_MOVED] : [], [], moved ? [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] : []);
    // The side result as written: a free row is inserted again with a new id, a held one keeps its own.
    const written = sideResults.find((each) => each.sportEventParticipantId === side.sportEventParticipantId && each.roundNumber === side.roundNumber);
    if (written === undefined) throw new Error(`Runner ${side.sportEventParticipantId}'s result in Game ${at.gameId} was not answered by its write.`);
    this.deps.logger?.info({ sportEventId, sideResultId: written.sideResultId, source: source.kind }, 'Wrote one runner\'s race result');
    return { sideResultId: written.sideResultId };
  }

  /**
   * The event a finishing order is for, refused with 422 EVENT_SCORING_FAMILY_MISMATCH when its
   * sport's scoring family does not keep race results. Null when there is no such event; the
   * handler has already answered 404 for that.
   */
  async requireRaceScoredEvent(sportEventId: string): Promise<SportEvent | null> {
    const event = await this.deps.events.findById(sportEventId);
    if (event && !this.deps.storesRaceResults(event)) {
      this.deps.logger?.warn({ sportEventId, sport: event.sport }, 'Refused a race result for an event whose scoring family does not keep them');
      throw new RaceResultError(
        `Sport event ${sportEventId} is a ${event.sport} event, whose scoring family does not keep race results.`,
        'EVENT_SCORING_FAMILY_MISMATCH',
        422,
      );
    }
    return event;
  }
}

function raceResultRowError(row: RaceResultRowInput, isOfficial: boolean, rowsNamingRunner: number): RaceResultRowError | null {
  if (rowsNamingRunner > 1) return RaceResultRowError.DUPLICATE_PARTICIPANT;
  const finished = row.resultStatus === GameSideStatus.FINISHED;
  if (!finished && row.finishPosition !== null) return RaceResultRowError.POSITION_WITHOUT_FINISH;
  if (finished && isOfficial && row.finishPosition === null) return RaceResultRowError.FINISH_WITHOUT_POSITION;
  return null;
}

/** The places of every finisher that has one. */
function finishingPlaces(results: Iterable<Pick<RaceResultValues, 'resultStatus' | 'finishPosition'>>): number[] {
  return [...results].flatMap((result) => (
    result.resultStatus === GameSideStatus.FINISHED && result.finishPosition !== null ? [result.finishPosition] : []
  ));
}

/** A runner's place in one feed session, on the event's field. */
interface RaceFinish {
  sportEventParticipantId: string;
  /** The feed's id of the runner, for the change row of an override the write meets. */
  externalId: string;
  status: GameSideStatusValue;
  position: number | null;
}

/**
 * A session's runners as finishes on the event's field: each through its provider mapping to its
 * field row, with the runners no participant is mapped to and those mapped but not on the field,
 * each counted as skipped by the caller. A runner's place is kept only for one that finished.
 */
function finishesOf(
  session: Pick<RaceSessionUpdate, 'runners'>,
  participantIdByExternalId: ReadonlyMap<string, string>,
  entryIdByParticipantId: ReadonlyMap<string, string>,
): { finishes: RaceFinish[]; unmapped: string[]; offField: string[] } {
  const placed: { finishes: RaceFinish[]; unmapped: string[]; offField: string[] } = { finishes: [], unmapped: [], offField: [] };
  for (const runner of session.runners) {
    const participantId = participantIdByExternalId.get(runner.participantExternalId);
    const sportEventParticipantId = participantId === undefined ? undefined : entryIdByParticipantId.get(participantId);
    if (participantId === undefined) placed.unmapped.push(runner.participantExternalId);
    else if (sportEventParticipantId === undefined) placed.offField.push(runner.participantExternalId);
    else placed.finishes.push({ sportEventParticipantId, externalId: runner.participantExternalId, status: runner.status, position: runner.status === GameSideStatus.FINISHED ? runner.position : null });
  }
  return placed;
}

/**
 * Whether a runner's finish differs from the stored one: how its race ended and its place, the
 * race result fact's own equality (RACE_RESULT); a runner with no stored result differs. The one
 * comparison of a finish: the writer's (`persistSessionUpdatesForSportEvent`) and a refused
 * batch's count (`countFinishesDiffering`, #3798) both ask it.
 */
function finishDiffers(stored: Pick<FieldSideResult, 'status' | 'position'> | undefined, finish: Pick<FieldSideWrite, 'status' | 'position'>): boolean {
  const held = stored === undefined ? null : raceResultOfSide(stored);
  const incoming = raceResultOfSide(finish);
  return held === null || incoming === null ? held !== incoming : !RACE_RESULT.equal(incoming, held);
}

/** A race is its event's round 1 (#2008): one FIELD Game with every runner a side. */
const RACE_ROUND_NUMBER = 1;

/** A runner's stored result: its side result in the race's Game, which is official once COMPLETED. */
interface RaceResult {
  sportEventParticipantId: string;
  status: GameSideStatusValue;
  position: number | null;
  startPosition: number | null;
  isOfficial: boolean;
}

/** The race's results among the event's FIELD side results; a side result with no status is no race result. */
function raceResultsOf(results: readonly FieldSideResult[]): RaceResult[] {
  return results.flatMap((result) => (result.roundNumber === RACE_ROUND_NUMBER && result.status !== null ? [{
    sportEventParticipantId: result.sportEventParticipantId,
    status: result.status,
    position: result.position,
    startPosition: result.startPosition,
    isOfficial: result.gameStatus === MatchStatus.COMPLETED,
  }] : []));
}

function raceResultValues(result: RaceResult): RaceResultValues {
  return {
    resultStatus: result.status,
    finishPosition: result.position,
    startPosition: result.startPosition,
    isOfficial: result.isOfficial,
  };
}

function raceResultValuesEqual(before: RaceResultValues, after: RaceResultValues): boolean {
  return before.resultStatus === after.resultStatus
    && before.finishPosition === after.finishPosition
    && before.startPosition === after.startPosition
    && before.isOfficial === after.isOfficial;
}

/** What a feed write did to the standing overrides of runners' results it met (#3284). */
interface OverridesMet {
  effects: AdminOverrideSyncEffect[];
  flags: AdminOverrideFlagRaise[];
  rows: SyncWriteDetailRow[];
}

const RACE_RESULT = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.RACE_RESULT];

/**
 * A runner's result as the override fact holds it: how its race ended and its place; null where the
 * side holds no result yet. The one reading of a side as RACE_RESULT, for the feed's decision and
 * the override's own reads alike.
 */
export function raceResultOfSide(side: Pick<FieldSideWrite, 'status' | 'position'>): RaceResultFact | null {
  return side.status === null ? null : { status: side.status, position: side.position };
}

/**
 * The feed's runners a root admin's override stands on (#3284; rules/domain-model-conventions-rules.md
 * §17 *A fed value and an admin's override*), each decided by `decideAutoWrite` against the result
 * as stored. Answers the runners the write leaves as stored (the admin's value stands, or the feed
 * agrees with it); what each decision does to its override, its flag and its change row go to `met`.
 */
function decideOverriddenResults(
  finishes: readonly RaceFinish[],
  before: ReadonlyMap<string, FieldSideResult>,
  standing: readonly StandingAdminOverride[],
  providerCode: ProviderCode,
  met: OverridesMet,
): Set<string> {
  const heldOut = new Set<string>();
  if (standing.length === 0) return heldOut;
  for (const finish of finishes) {
    const stored = before.get(finish.sportEventParticipantId);
    const override = stored === undefined ? undefined : standing.find((each) => each.subjectId === stored.sideResultId);
    if (override === undefined || stored === undefined) continue;
    const storedResult = raceResultOfSide(stored);
    const incoming: RaceResultFact = { status: finish.status, position: finish.position };
    const outcome = decideAutoWrite(RACE_RESULT, override, storedResult, incoming);
    if (outcome.effect !== null) met.effects.push(outcome.effect);
    if (outcome.flag !== null) met.flags.push({ overrideId: override.id, flag: outcome.flag });
    if (outcome.decision !== AutoWriteDecision.CLOSE_ENTRY_AND_WRITE && outcome.decision !== AutoWriteDecision.WRITE) heldOut.add(finish.sportEventParticipantId);
    met.rows.push({
      id: override.id,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE,
      providerCode,
      externalId: finish.externalId,
      internalId: stored.sideResultId,
      ...(storedResult !== null && { before: { ...storedResult } }),
      after: { ...incoming },
      disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    });
  }
  return heldOut;
}
