/**
 * Stroke-play results (#2008): each round of a golf event is one FIELD Match with every golfer
 * who played it as a side, and a golfer's round is their side result in its Game, with strokes,
 * to-par and holes thru exactly as the feed or the admin sent them. The golfer's standing holds
 * the event totals and the event-wide rank. Everything a write changes, the side results, the
 * rounds' Game statuses and the standings, goes down in one transaction through the FIELD Game
 * port.
 *
 * Two writers, one storage path. `persistRoundUpdatesForSportEvent` is the provider sync
 * (score-publisher.ts): participantExternalId → provider mapping → the event's field row, with a
 * round the event does not have skipped (#118, #435). The admin correction surface, test events
 * only (#2074): preview, apply and single-cell update, resolving each uploaded row against the
 * event's field with the shared participant-row resolver.
 *
 * Rounds come only from the event's schedule, its Round rows (#375, #2008): a sync update for a
 * round the event does not have is skipped, and an admin score for one is refused (422
 * ROUND_BEYOND_SCHEDULE). An update past the round's last hole (its slot's period count, #2047) is skipped: golf playoff holes are not a
 * round and never count toward a score. A round's Game is COMPLETED once every golfer in it has
 * finished it. A golfer's sides come only from the rounds the feed reports them in, so a cut
 * golfer simply has no side in the rounds after it.
 */

import { AdminOverrideLockScope, type ProviderCode,
  AdminOverrideFact,
  ScoringFamily,
  type StandingAdminOverride,
  compareScores,
  GameSideStatus,
  latestParticipantRound,
  MatchStatus,
  isMatchDecided,
  isRoundCalledOff,
  isMatchUnplayed,
  MATCH_INITIAL_STATUS,
  PARTICIPANT_SCORING_DEFINITIONS,
  ParticipantStandingStatus,
  rankSortedScores,
  scoreRankOf,
  type SportEvent,
  type SportEventRound,
  SyncWriteSubject,
  type AdminOverrideSyncEffect,
  type EnterableFactsWrite,
  type FactSource, unheldFactsWriteOf } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { GolfRoundUpdate } from '@poolmaster/shared/dto';
import { EventWrite, type EventChange, type EventDerivations } from '../../events/event-derivations';
import type {
  AdminOverrideRepository,
  FieldGameRepository,
  FieldGameWrite,
  FieldRoundGame,
  FieldSideResult,
  FieldSideResultWritten,
  FieldSideWrite,
  FieldStanding,
  FieldStandingWrite,
  ParticipantProviderMappingRepository,
  ParticipantRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportEventRoundRepository,
  ScopeLocks,
} from '@poolmaster/shared/db';
import type { SyncWriteDetailRow, SyncWriteDiagnostics } from '../../ingestion/core/sync-write-diagnostics';
import { emptySyncWriteDiagnostics, mergeSyncWriteDiagnostics, OVERRIDE_DISPOSITIONS, summarizeSyncWriteRows } from '../../ingestion/core/sync-write-diagnostics';
import { feedIdsOfCandidates, matchAmong, resolveParticipantRow, type ParticipantRowResolution } from '../../sport-catalog/participant-row-resolver';
import type { ScoringFamilyEvent } from '../scoring-family-module';
import type { SettledSlotCorrections, SettledSlotsAsked } from '../settled-slot-corrections';
import { ADMIN_OVERRIDE_FACT_POLICIES, type FieldRowPlace, type StrokePlayRound } from '../../admin-overrides/fact-policies';
import { eventPlaceIsFed } from '../event-place-source';
import { AutoWriteDecision, decideAutoWrite, type AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import { standingOverridesToWrite } from '../../admin-overrides/scope-locks';
import { DomainEventType, type ResultChange } from '../../domain-events';
import type { RoundCallOffPlan } from '../round-call-off';

export class StrokePlayResultError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'StrokePlayResultError';
  }
}

export interface GolfRoundPersistenceResult {
  updatesReturned: number;
  updatesPersisted: number;
  updatesSkipped: number;
  writeDiagnostics: SyncWriteDiagnostics;
  /** The event's change when the write moved a round's Game or recorded the feed's final word (#3111): the publisher derives it. */
  changed: readonly EventChange[];
  /** The feed's participant ids no participant is mapped to (#1999): the publisher raises a finding for each. */
  unmappedExternalIds?: readonly string[];
  /** The root admin overrides of rounds the write met and flags (#3284): the publisher raises or bumps each one's finding. */
  overrideFlags?: readonly AdminOverrideFlagRaise[];
  /** The overrides of rounds the write closed: the publisher resolves each one's open finding. */
  closedOverrideIds?: readonly string[];
}

export type GolfRoundStatus = GolfRoundUpdate['status'];

export interface GolfScoreRowInput {
  participantId?: string;
  externalId?: string;
  strokes: number | null;
  scoreToPar: number;
  thru?: number;
  status: GolfRoundStatus;
  /** True on the round the cut ended the golfer's event in: the standing turns ELIMINATED. */
  missedCut?: boolean;
  completedAt?: string;
}

export type GolfScoreResolution = ParticipantRowResolution;
export type GolfScoreChange = 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'SKIPPED';

export interface GolfRoundValues {
  strokes: number | null;
  scoreToPar: number;
  thru: number | null;
  status: GolfRoundStatus;
}

export interface GolfScorePreviewRow {
  row: GolfScoreRowInput;
  resolution: GolfScoreResolution;
  sportEventParticipantId: string | null;
  participantName: string | null;
  change: GolfScoreChange;
  before: GolfRoundValues | null;
  after: GolfRoundValues;
}

/**
 * What a root admin's round entry read under the event's lock before it asked the write (#3731):
 * the event's round, and the change's settled slots. The write reads neither a second time.
 */
export interface RoundEntryRead {
  round: SportEventRound;
  settled: SettledSlotsAsked | null;
}

export interface GolfRoundScorePatch {
  strokes?: number;
  scoreToPar?: number;
  thru?: number | null;
  status?: GolfRoundStatus;
  missedCut?: boolean;
  completedAt?: string | null;
}

export interface StrokePlayResultServiceDeps {
  /** The event its scoring family is checked on. */
  events: Pick<SportEventRepository, 'findById'>;
  rounds: SportEventRoundRepository;
  field: SportEventParticipantRepository;
  participants: ParticipantRepository;
  mappings: ParticipantProviderMappingRepository;
  fieldGames: FieldGameRepository;
  /** The standing overrides of the rounds a feed write meets (#3284): read once per write. */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  /**
   * Whether an event of this sport keeps golf round scores, by its sport's scoring family. The
   * admin corrections refuse any other event rather than write golf results onto it.
   */
  storesGolfRoundScores: (event: ScoringFamilyEvent) => boolean;
  /** The event's lock, each write's first step (#3113). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  /** Raises a round changed in a slot that has settled, for a root admin (18.B). */
  settledSlots: Pick<SettledSlotCorrections, 'raiseIfSettled'>;
  /**
   * Writes the event's derived facts in the same unit of work as an admin's scores (#3111). The
   * feed's rounds derive once per batch in the score publisher instead.
   */
  derivations: Pick<EventDerivations, 'afterWrite'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** One golfer's round as it is to be written. */
interface RoundWrite {
  sportEventParticipantId: string;
  round: SportEventRound;
  /** The golfer's strokes and to par; null only for a round a root admin cleared, which the golfer has not played. */
  strokes: number | null;
  scoreToPar: number | null;
  thru: number | null;
  status: GolfRoundStatus;
  /** Whether the golfer missed the cut; null keeps what their standing holds (an admin's round that says nothing of the cut). */
  missedCut: boolean | null;
  /** When the golfer finished the round, as sent; null for none sent, which keeps the round's Game's stored completion. */
  completedAt: Date | null;
  /** The golfer's place as the feed states it (#2352); none from admin scores or a feed that states none. */
  place?: { position: number; tied: boolean };
}

/**
 * Owns stroke-play round results and the golfers' standings, stored as the feed or admin sent them.
 */
export class StrokePlayResultService {
  constructor(private readonly deps: StrokePlayResultServiceDeps) {}

  // ===========================================================================
  // Sync path (score-publisher.ts).
  // ===========================================================================

  async persistRoundUpdatesForSportEvent(
    sportEventId: string,
    rounds: readonly GolfRoundUpdate[],
    providerCode: ProviderCode,
    /**
     * The feed calls the tournament final (#2013): its slot completes on it. Or the feed called it
     * off (18.A): its rounds not yet completed are cancelled, and the call is its final word, so a
     * slot with a round played completes on it (#2384).
     */
    { final = false, cancelled = false }: { final?: boolean; cancelled?: boolean } = {},
  ): Promise<GolfRoundPersistenceResult> {
    if (rounds.length === 0 && !cancelled) {
      return { updatesReturned: 0, updatesPersisted: 0, updatesSkipped: 0, writeDiagnostics: emptySyncWriteDiagnostics(), changed: [] };
    }
    const { latest, skipped, unmappedExternalIds } = await this.roundWritesOf(sportEventId, rounds, providerCode);
    const { diagnostics, wrote, results, overrideFlags, closedOverrideIds } = await this.writeRounds(sportEventId, latest, { final, cancelled, feed: { providerCode } });
    return {
      changed: [{ sportEventId, wrote, results }],
      overrideFlags,
      closedOverrideIds,
      updatesReturned: rounds.length,
      // A golfer-round sent twice in one payload counts once: it is compared and written once.
      updatesPersisted: latest.length,
      updatesSkipped: skipped,
      writeDiagnostics: diagnostics,
      unmappedExternalIds: [...unmappedExternalIds],
    };
  }

  /**
   * The feed's rounds as the writes they are: each mapped golfer's round of a round the event has,
   * the last sent where a golfer's round comes twice, with how many were skipped and the golfers no
   * participant is mapped to. Reads the event's rounds, the golfers' mappings and its field; writes nothing.
   */
  private async roundWritesOf(sportEventId: string, rounds: readonly GolfRoundUpdate[], providerCode: ProviderCode): Promise<{
    latest: Array<RoundWrite & { participantExternalId: string }>;
    skipped: number;
    unmappedExternalIds: ReadonlySet<string>;
  }> {
    const { logger } = this.deps;

    // A score for a round the event does not have is skipped: rounds come only from the event's
    // schedule, its Round rows, never from a score (#118, #375, #435, #2008).
    const reportedRoundNumbers = [...new Set(rounds.map((round) => round.round))];
    const eventRounds = await this.deps.rounds.findBySportEvent(sportEventId);
    const roundByNumber = new Map(eventRounds.map((round) => [round.roundNumber, round]));
    const missingRoundNumbers = reportedRoundNumbers.filter((roundNumber) => !roundByNumber.has(roundNumber));
    if (missingRoundNumbers.length > 0) {
      logger?.warn(
        { action: 'liveScore.golf.unscheduledRoundSkipped', data: { sportEventId, roundNumbers: missingRoundNumbers } },
        'Skipping golf round update(s) for round(s) the event does not have',
      );
    }

    const externalIds = [...new Set(rounds.map((round) => round.participantExternalId))];
    const participantIdByExternalId = new Map(
      (await this.deps.mappings.findByProviderExternalIds(providerCode, { sportEventId }, externalIds)).map((mapping) => [mapping.externalId, mapping.participantId]),
    );
    const entryIdByParticipantId = new Map(
      (await this.deps.field.findBySportEvent(sportEventId)).map((entry) => [entry.participantId, entry.id]),
    );

    let skipped = 0;
    const unmappedExternalIds = new Set<string>();
    const writes: Array<RoundWrite & { participantExternalId: string }> = [];
    for (const round of rounds) {
      if (missingRoundNumbers.includes(round.round)) {
        // Logged once above, with every round number skipped.
        skipped += 1;
        continue;
      }
      const eventRound = roundByNumber.get(round.round);
      // A round's holes are its slot's periods (#2047): eighteen for a golf tournament.
      const holes = eventRound?.slot.periods?.count;
      if (round.thru !== undefined && holes !== undefined && round.thru > holes) {
        // Its to-par may include playoff holes, so no part of it is stored.
        logger?.warn(
          { action: 'liveScore.golf.holeBeyondRoundSkipped', data: { sportEventId, externalId: round.participantExternalId, round: round.round, thru: round.thru, holes } },
          'Skipping golf round update — it reports holes past the round\'s last, which are a playoff and never scored',
        );
        skipped += 1;
        continue;
      }
      if (round.strokes === null) {
        logger?.debug(
          { action: 'liveScore.golf.nullStrokesSkipped', data: { providerCode, externalId: round.participantExternalId, round: round.round } },
          'Skipping golf round update — provider does not expose per-round strokes',
        );
        skipped += 1;
        continue;
      }
      const participantId = participantIdByExternalId.get(round.participantExternalId);
      if (!participantId) {
        // Logged once below, with every unmapped golfer.
        unmappedExternalIds.add(round.participantExternalId);
        skipped += 1;
        continue;
      }
      const sportEventParticipantId = entryIdByParticipantId.get(participantId);
      if (!sportEventParticipantId || !eventRound) {
        logger?.warn(
          { action: 'liveScore.golf.noSportEventParticipant', data: { participantId, externalId: round.participantExternalId, sportEventId } },
          'Skipping golf round update — no SportEventParticipant row for participant in this event',
        );
        skipped += 1;
        continue;
      }
      writes.push({
        participantExternalId: round.participantExternalId,
        sportEventParticipantId,
        round: eventRound,
        strokes: round.strokes,
        scoreToPar: round.scoreToPar,
        thru: round.thru ?? null,
        status: round.status,
        missedCut: round.missedCut ?? false,
        completedAt: round.completedAt ? new Date(round.completedAt) : null,
        ...(round.place === undefined ? {} : { place: round.place }),
      });
    }
    if (unmappedExternalIds.size > 0) {
      // One line a tick, not one per golfer (#1183); each is raised as a sync finding by the
      // publisher, deduplicated, from what this returns (#1999).
      logger?.warn(
        { action: 'liveScore.golf.unmappedExternalId', data: { providerCode, sportEventId, externalIds: [...unmappedExternalIds] } },
        'Skipping golf round updates for provider participants with no internal mapping',
      );
    }

    // A payload can carry the same golfer's round more than once; the last one is what the
    // provider says now, so it is the one compared and written.
    const latest = [...new Map(writes.map((write) => [roundKey(write.sportEventParticipantId, write.round.roundNumber), write])).values()];
    return { latest, skipped, unmappedExternalIds };
  }

  /**
   * How many of a batch's rounds differ from the stored ones (#3798), for a batch the publisher
   * refuses (an event past its correction window, every Game of it decided): each mapped golfer's
   * round, by the writer's own comparison (`sameSide`), a round not stored counting as one that
   * differs. It writes nothing. Four statements: the event's rounds, the golfers' mappings, its
   * field, and its stored rounds.
   */
  async countRoundsDiffering(sportEventId: string, rounds: readonly GolfRoundUpdate[], providerCode: ProviderCode): Promise<number> {
    if (rounds.length === 0) return 0;
    const { latest } = await this.roundWritesOf(sportEventId, rounds, providerCode);
    if (latest.length === 0) return 0;
    const storedByKey = new Map((await this.deps.fieldGames.findResults(sportEventId)).map((result) => [roundKey(result.sportEventParticipantId, result.roundNumber), result]));
    return latest.filter((write) => {
      const before = storedByKey.get(roundKey(write.sportEventParticipantId, write.round.roundNumber));
      return before === undefined || !sameSide(before, sideWriteOf(write));
    }).length;
  }

  /**
   * Writes the golfers' rounds and, in the same transaction, every standing the write moves:
   * each named golfer's totals, status and the event-wide rank, which one golfer's new score can
   * change for everyone. Only the rounds and standings whose values changed are written.
   */
  private async writeRounds(
    sportEventId: string,
    sent: ReadonlyArray<RoundWrite & { participantExternalId?: string }>,
    {
      final = false,
      cancelled = false,
      feed,
      direct,
      settled,
      roundStatus,
    }: {
      final?: boolean;
      cancelled?: boolean;
      /**
       * A round's FIELD Game status written by a root admin (#3700): its call-off (CANCELLED, which
       * creates the Game where the round has none, as the feed's call-off does), or the status a
       * removed correction of it writes back. Every golfer is totalled again, since a called-off
       * round counts for nobody. Sent with no golfer's round: the write is the round's Game alone.
       */
      roundStatus?: { roundNumber: number; status: MatchStatus };
      /** The feed's write: each round a root admin's override stands on is decided against it (#3284). Absent for an admin's own write. */
      feed?: { providerCode: ProviderCode };
      /**
       * A write outside the feed's sync, which no override is decided against: a root admin's entry or
       * an override's action (#3284), or the feed's round a removed correction held out, written back
       * as the feed's (#3502). Who writes it, and when.
       */
      direct?: { source: FactSource; at: Date };
      /** The change's settled slots, read by the root admin's entry under the event's lock before it asked the write (#3731). */
      settled?: SettledSlotsAsked | null;
    } = {},
  ): Promise<{ diagnostics: SyncWriteDiagnostics; wrote: EventWrite[]; results: ResultChange[]; overrideFlags: AdminOverrideFlagRaise[]; closedOverrideIds: string[]; sideResults: readonly FieldSideResultWritten[] }> {
    // A tick that sends no round and no call on the tournament has nothing to write or to read.
    if (sent.length === 0 && !final && !cancelled && roundStatus === undefined) return { diagnostics: emptySyncWriteDiagnostics(), wrote: [], results: [], overrideFlags: [], closedOverrideIds: [], sideResults: [] };
    // The event's lock before anything the write is decided on is read (#3113): two writers of
    // one event's rounds come one after the other, each with its own results version.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    // The feed's last word on the tournament, FINAL (#2013) or its call-off (#2384), is recorded once:
    // the slot completes on it with what was played, unless every round was cancelled. The feed
    // repeats it on every tick after; only its first call is news.
    const feedFinal = (final || cancelled) && !(await this.deps.fieldGames.hasFeedFinal(sportEventId));
    if (sent.length === 0 && !feedFinal && !cancelled && roundStatus === undefined) return { diagnostics: emptySyncWriteDiagnostics(), wrote: [], results: [], overrideFlags: [], closedOverrideIds: [], sideResults: [] };
    // The feed's write reads the rounds' standing overrides before the stored rounds, under the event's lock in the
    // batch's unit of work (#3501): no root admin's entry comes between this read, the stored
    // rounds read next, and the write. One read, however many golfers.
    // Where the event's place is fed (`eventPlaceIsFed`), the places root admins' overrides stand on
    // are read in the same read: no write moves them but the feed's own stated place, decided
    // against each (#3284). Who writes says which event it is, with no read: the feed and a write
    // back of the feed's value are on a synced event, a root admin's entry (ADMIN) on a real one; a
    // test event's write is TEST_DATA, and an upload with neither (`applyRoundScores`) is the test
    // event upload, which its route takes only for a test event.
    const placeFed = eventPlaceIsFed(STROKE_PLAY_EVENT, { isTestEvent: feed === undefined && (direct === undefined || direct.source.kind === 'TEST_DATA') });
    const factsHeld = [...(feed === undefined ? [] : [AdminOverrideFact.STROKE_PLAY_ROUND, AdminOverrideFact.GAME_STATUS]), ...(placeFed ? [AdminOverrideFact.FIELD_ROW_PLACE] : [])];
    const standingOverrides = factsHeld.length === 0 ? [] : await standingOverridesToWrite(this.deps.overrides, factsHeld, { sportEventId });
    const standingRounds = standingOverrides.filter((override) => override.fact === AdminOverrideFact.STROKE_PLAY_ROUND);
    const standingPlaces = standingOverrides.filter((override) => override.fact === AdminOverrideFact.FIELD_ROW_PLACE);
    const [stored, standings] = await Promise.all([
      this.deps.fieldGames.findResults(sportEventId),
      this.deps.fieldGames.findStandings(sportEventId),
    ]);
    const storedByKey = new Map(stored.map((result) => [roundKey(result.sportEventParticipantId, result.roundNumber), result]));
    const asOf = this.deps.now();

    // A round a root admin called off (#3700) holds its FIELD Game's status against the feed: the
    // feed's status for it, from the rounds it sends or its call-off of the tournament, is decided
    // against the standing GAME_STATUS override (`decideAutoWrite`), and a round the decision keeps
    // is held out of the write whole, its golfers' rounds with it.
    const standingStatuses = standingOverrides.filter((override) => override.fact === AdminOverrideFact.GAME_STATUS);
    const decidedStatuses = feed === undefined || standingStatuses.length === 0
      ? NO_ROUND_STATUSES_MET
      : decideRoundStatuses(sent, stored, await this.deps.fieldGames.findRoundGames([sportEventId]), standingStatuses, { cancelled, providerCode: feed.providerCode, asOf });
    const writes = decidedStatuses.heldRounds.size === 0 ? sent : sent.filter((write) => !decidedStatuses.heldRounds.has(write.round.roundNumber));

    const sideWrites = writes.map((write) => ({ write, side: sideWriteOf(write), before: storedByKey.get(roundKey(write.sportEventParticipantId, write.round.roundNumber)) }));
    const decidedRounds = feed === undefined ? NO_OVERRIDES_MET : this.decideOverriddenRounds(sideWrites, standingRounds, feed.providerCode);
    const planned = sideWrites.filter(({ before }) => before === undefined || !decidedRounds.heldOut.has(before.sideResultId)).map(({ write, side, before }) => (
      { write, side, before, disposition: before === undefined ? 'CREATED' as const : sameSide(before, side) ? 'UNCHANGED' as const : 'UPDATED' as const }
    ));
    const changed = planned.filter((plan) => plan.disposition !== 'UNCHANGED');
    // A round written or corrected in a slot that has settled leaves its contests' standings behind:
    // raised before the write (SettledSlotCorrections says why).
    await this.deps.settledSlots.raiseIfSettled(sportEventId, [...new Set(changed.map((plan) => plan.write.round.slot.seasonSlotId))], [], settled ?? undefined);

    // The event's results as they stand after the write: every golfer's rounds, by field row.
    const merged = new Map<string, FieldSideWrite & { roundNumber: number }>(storedByKey);
    for (const { write, side } of changed) {
      merged.set(roundKey(write.sportEventParticipantId, write.round.roundNumber), { ...side, roundNumber: write.round.roundNumber });
    }
    const fedGames = gameWritesOf(changed.map((plan) => plan.write), [...merged.values()], stored, asOf);
    // A root admin's status for a round is its Game's alone: it is written with no golfer's round
    // (`writeRoundStatus` sends none), so the round's Game is the write's only one.
    const games = roundStatus === undefined ? fedGames : [{ roundNumber: roundStatus.roundNumber, status: roundStatus.status, completedAt: null, sides: [] }];

    // The feed called the tournament off (18.A): its rounds not yet decided are cancelled, once. The
    // feed repeats the call on every tick after it; with every round decided there is nothing left.
    const cancelUnfinished = cancelled
      && (games.some((game) => !isMatchDecided(game.status)) || await this.deps.fieldGames.hasUndecidedRounds(sportEventId));

    // A called-off round counts for nobody in the standing (#3529), as in contest scoring (#3359).
    // Each round's FIELD Game status as the write leaves it: a written round takes its new status, a
    // call-off cancels every round still undecided.
    const roundStatusBefore = new Map(stored.map((result) => [result.roundNumber, result.gameStatus]));
    const roundStatusAfter = new Map(roundStatusBefore);
    for (const game of games) roundStatusAfter.set(game.roundNumber, game.status);
    if (cancelUnfinished) {
      for (const [roundNumber, status] of roundStatusAfter) if (!isMatchDecided(status)) roundStatusAfter.set(roundNumber, MatchStatus.CANCELLED);
    }
    const calledOffOf = (statuses: ReadonlyMap<number, MatchStatus>): Set<number> => new Set([...statuses].filter(([, status]) => isRoundCalledOff(status)).map(([roundNumber]) => roundNumber));
    const calledOffBefore = calledOffOf(roundStatusBefore);
    const calledOff = calledOffOf(roundStatusAfter);
    // A round called off, or a call-off taken back, moves every golfer's totals, not only those named.
    const callOffMoved = [...calledOff].some((roundNumber) => !calledOffBefore.has(roundNumber)) || [...calledOffBefore].some((roundNumber) => !calledOff.has(roundNumber));

    // A write that is not the feed's (a root admin's round, a removed correction's held round) states
    // no place: on an event whose places are fed it keeps every place the feed stated, rather than
    // working the field's places out from to-par over them.
    const keepPlaces = placeFed && feed === undefined;
    const held = holdPlaces(standingWritesOf(writes, [...merged.values()], standings, asOf, { calledOff, everyGolfer: callOffMoved, keepPlaces }), standings, standingPlaces, writes, feed);
    const standingWrites = held.standings;
    const decided = mergeOverridesMet(mergeOverridesMet(decidedRounds, decidedStatuses), held.met);
    const standingByEntry = new Map(standings.map((standing) => [standing.sportEventParticipantId, standing]));
    const changedStandings = standingWrites.filter((write) => {
      const before = standingByEntry.get(write.sportEventParticipantId);
      return before === undefined || !sameStanding(before, write);
    });
    const statusMoved = games.length > 0 || feedFinal || cancelUnfinished;
    // A round the feed called off that it now scores leaves CANCELLED, which its slot's lock reads.
    const writtenRounds = new Set(games.map((game) => game.roundNumber));
    const uncancelled = stored.some((result) => result.gameStatus === MatchStatus.CANCELLED && writtenRounds.has(result.roundNumber));
    const enterableFacts: EnterableFactsWrite | undefined = feed !== undefined
      ? { source: { kind: 'FEED', providerCode: feed.providerCode }, at: asOf, overrideEffects: decided.effects }
      : direct === undefined ? undefined : unheldFactsWriteOf(direct.source, direct.at);
    // The write's results changed; an override's effect alone changes none (#3113).
    const resultsChanged = games.length > 0 || changedStandings.length > 0 || feedFinal || cancelUnfinished;
    let sideResults: readonly FieldSideResultWritten[] = [];
    if (resultsChanged || decided.effects.length > 0) {
      // The event's new results version, with what follows it, is the caller's results step (#3113).
      ({ sideResults } = await this.deps.fieldGames.applyResults(sportEventId, {
        games,
        standings: changedStandings,
        // Read above under the event's lock: the write reads them no second time.
        standingsBefore: standings,
        jobs: [],
        writtenAt: asOf,
        ...(feedFinal && { feedFinalAt: asOf }),
        ...(cancelUnfinished && { cancelUnfinished }),
        ...(enterableFacts !== undefined && { enterableFacts }),
      }));
    }

    const changedStandingIds = new Set(changedStandings.map((write) => write.sportEventParticipantId));
    const roundRows: SyncWriteDetailRow[] = planned.map((plan) => ({
      id: `golf-round:${plan.write.sportEventParticipantId}:${plan.write.round.roundNumber}`,
      entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_SIDE_RESULT,
      disposition: plan.disposition,
      ...(plan.write.participantExternalId ? { participantExternalId: plan.write.participantExternalId } : {}),
      ...(plan.before ? { before: comparableSide(plan.before) } : {}),
      after: comparableSide(plan.side),
    }));
    // The named golfers' standings: every one of them has one after the write.
    const named = new Set(writes.map((write) => write.sportEventParticipantId));
    const standingRows: SyncWriteDetailRow[] = standingWrites.filter((after) => named.has(after.sportEventParticipantId)).map((after) => {
      const entryId = after.sportEventParticipantId;
      const before = standingByEntry.get(entryId);
      return {
        id: `golf-standing:${entryId}`,
        entityType: SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING,
        disposition: before === undefined ? 'CREATED' : changedStandingIds.has(entryId) ? 'UPDATED' : 'UNCHANGED',
        internalId: before?.id,
        ...(before ? { before: comparableStanding(before) } : {}),
        after: comparableStanding(after),
      };
    });
    return { sideResults, overrideFlags: decided.flags, closedOverrideIds: decided.effects.flatMap((effect) => (effect.effect === 'CLOSE' ? [effect.overrideId] : [])), diagnostics: mergeSyncWriteDiagnostics([summarizeSyncWriteRows(roundRows), summarizeSyncWriteRows(standingRows), summarizeSyncWriteRows(decided.rows)]), wrote: [
      ...(statusMoved ? [EventWrite.MATCH_STATUS_MOVED] : []),
      // The call-off cancels the rounds still unfinished, and a score on a called-off round takes it
      // back out: either moves what its slot's lock reads.
      ...(cancelUnfinished || uncancelled ? [EventWrite.GAMES_CANCELLED] : []),
    ], results: resultsChanged ? [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] : [] };
  }

  /**
   * The feed's rounds that a root admin's override stands on (#3284; rules/domain-model-conventions-rules.md
   * §17 *A fed value and an admin's override*), each decided by `decideAutoWrite` against the round as
   * stored: `standing` is the event's standing round overrides, read under its lock. A round the decision keeps, or
   * whose override closes as agreed, is held out of the write; what each decision does to its
   * override rides the write, and its flag and change row go back to the publisher.
   */
  private decideOverriddenRounds(writes: ReadonlyArray<{ write: RoundWrite & { participantExternalId?: string }; side: FieldSideWrite; before: FieldSideResult | undefined }>, standing: readonly StandingAdminOverride[], providerCode: ProviderCode): OverridesMet {
    if (standing.length === 0) return NO_OVERRIDES_MET;
    const met: OverridesMet = { heldOut: new Set(), effects: [], flags: [], rows: [] };
    for (const { write, side, before } of writes) {
      const override = before === undefined ? undefined : standing.find((each) => each.subjectId === before.sideResultId);
      if (override === undefined || before === undefined) continue;
      const storedRound = strokePlayRoundOf(before);
      const incoming = strokePlayRoundOf(side);
      const outcome = decideAutoWrite(STROKE_PLAY_ROUND, override, storedRound, incoming);
      if (outcome.effect !== null) met.effects.push(outcome.effect);
      if (outcome.flag !== null) met.flags.push({ overrideId: override.id, flag: outcome.flag });
      if (outcome.decision !== AutoWriteDecision.CLOSE_ENTRY_AND_WRITE && outcome.decision !== AutoWriteDecision.WRITE) met.heldOut.add(before.sideResultId);
      met.rows.push({
        id: override.id,
        entityType: SyncWriteSubject.ADMIN_OVERRIDE,
        providerCode,
        ...(write.participantExternalId === undefined ? {} : { externalId: write.participantExternalId }),
        internalId: before.sideResultId,
        before: { ...storedRound },
        after: { ...incoming },
        disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
      });
    }
    return met;
  }

  /**
   * A field row's place in its event, written by hand (#3284): what a root admin's FIELD_ROW_PLACE
   * entry and its override's actions write, only where the event's place is fed (the entry asks
   * `eventPlaceIsFed` first). A FEED source writes the feed's place a removed correction held out,
   * as the feed's (#3502); a null place clears it, the removal of a fill where the feed had stated
   * none. The standing keeps its status and totals, and the event's results version moves with the
   * write. 409 EVENT_PLACE_NO_STANDING for a row with no standing yet: a place comes with a result.
   */
  async writePlace(sportEventId: string, sportEventParticipantId: string, place: FieldRowPlace | null, source: FactSource, at: Date): Promise<void> {
    // The event's lock before the standing the write is decided on is read (#3113).
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const [standing] = await this.deps.fieldGames.findStandingsOfRows([sportEventParticipantId]);
    if (standing === undefined) {
      throw new StrokePlayResultError(`Field row ${sportEventParticipantId} of sport event ${sportEventId} has no standing yet.`, 'EVENT_PLACE_NO_STANDING', 409);
    }
    await this.deps.fieldGames.applyResults(sportEventId, {
      games: [],
      standingsBefore: [standing],
      standings: [{
        sportEventParticipantId,
        status: standing.status,
        total: standing.total,
        scoreToPar: standing.scoreToPar,
        asOf: at,
        position: place?.position ?? null,
        displayPosition: place?.displayPosition ?? null,
      }],
      jobs: [],
      writtenAt: at,
      enterableFacts: unheldFactsWriteOf(source, at),
    });
    // The results step gives the event its new results version (#3113), which its boards read;
    // the place as it stands, written again, changes no result and the event keeps its version.
    const moved = standing.position !== (place?.position ?? null) || standing.displayPosition !== (place?.displayPosition ?? null);
    await this.deps.derivations.afterWrite([sportEventId], [], [], moved ? [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId }] : []);
  }

  // ===========================================================================
  // Admin score-correction surface, test events only (#2074).
  // ===========================================================================

  /** Dry run — resolves every row against the event's field and reports the change it would make. Writes nothing. */
  async previewRoundScores(sportEventId: string, roundNumber: number, rows: GolfScoreRowInput[]): Promise<GolfScorePreviewRow[]> {
    return (await this.previewOnRound(sportEventId, roundNumber, rows)).preview;
  }

  /** The preview, with the round it is for: apply writes onto that round without reading it again. */
  private async previewOnRound(sportEventId: string, roundNumber: number, rows: GolfScoreRowInput[]): Promise<{ round: SportEventRound; preview: GolfScorePreviewRow[] }> {
    await this.requireGolfScoredEvent(sportEventId);
    const round = await this.requireRound(sportEventId, roundNumber);
    const [field, stored] = await Promise.all([
      this.deps.field.findBySportEvent(sportEventId),
      this.deps.fieldGames.findResults(sportEventId),
    ]);
    const participants = await this.deps.participants.findByIds(field.map((entry) => entry.participantId));
    const feedIds = await feedIdsOfCandidates(rows, participants, this.deps.mappings);
    const entryIdByParticipantId = new Map(field.map((entry) => [entry.participantId, entry.id]));
    const existingByEntry = new Map(stored.filter((result) => result.roundNumber === roundNumber).map((result) => [result.sportEventParticipantId, result]));

    const preview = await Promise.all(rows.map(async (row): Promise<GolfScorePreviewRow> => {
      const resolved = await resolveParticipantRow(row, matchAmong(participants, feedIds));
      const after: GolfRoundValues = { strokes: row.strokes, scoreToPar: row.scoreToPar, thru: row.thru ?? null, status: row.status };
      const sportEventParticipantId = resolved.participant ? entryIdByParticipantId.get(resolved.participant.id) ?? null : null;
      if (resolved.resolution !== 'MATCHED' || !sportEventParticipantId) {
        return { row, resolution: resolved.resolution, sportEventParticipantId: null, participantName: null, change: 'CREATE' as const, before: null, after };
      }
      const existing = existingByEntry.get(sportEventParticipantId);
      const before = existing ? roundValuesOf(existing) : null;
      // Apply stores nothing for a row with no strokes, as the sync path skips it.
      const change: GolfScoreChange = row.strokes === null
        ? 'SKIPPED'
        : !before ? 'CREATE' : golfRoundValuesEqual(before, after) ? 'UNCHANGED' : 'UPDATE';
      return { row, resolution: 'MATCHED' as const, sportEventParticipantId, participantName: resolved.participant?.name ?? null, change, before, after };
    }));
    return { round, preview };
  }

  /** Applies a previewed upload — all or none, 422 when any row is unresolved — with the standings, as the sync path does. */
  async applyRoundScores(sportEventId: string, roundNumber: number, rows: GolfScoreRowInput[]): Promise<void> {
    const { round, preview } = await this.previewOnRound(sportEventId, roundNumber, rows);
    const unresolved = preview.filter((row) => row.resolution !== 'MATCHED' || !row.sportEventParticipantId);
    if (unresolved.length > 0) {
      throw new StrokePlayResultError(
        `${unresolved.length} round score row(s) could not be resolved to a golfer.`,
        'ROUND_SCORE_ROWS_UNRESOLVED',
        422,
      );
    }
    for (const row of preview) requireThruWithinRound(round, row.row.thru ?? null);
    const writes = preview.flatMap((row): RoundWrite[] => (row.row.strokes === null || row.sportEventParticipantId === null ? [] : [{
      sportEventParticipantId: row.sportEventParticipantId,
      round,
      strokes: row.row.strokes,
      scoreToPar: row.row.scoreToPar,
      thru: row.row.thru ?? null,
      status: row.row.status,
      missedCut: row.row.missedCut ?? false,
      completedAt: row.row.completedAt ? new Date(row.row.completedAt) : null,
    }]));
    const { wrote, results } = await this.writeRounds(sportEventId, writes);
    await this.deps.derivations.afterWrite([sportEventId], wrote, [], results);
  }

  /**
   * Single-cell correction of one golfer's round. Unpatched values keep what was recorded. A
   * correction that would create the round must carry strokes and to par, because the server
   * never fills either in (#116, #398). A root admin's entry passes what it read under the event's
   * lock (`read`), which the write reads no second time (#3731). Answers the golfer's side result as
   * written: null where the round was the one stored, and nothing was written.
   */
  async updateRoundScore(sportEventId: string, roundNumber: number, sportEventParticipantId: string, patch: GolfRoundScorePatch, source: HandSource, read?: RoundEntryRead): Promise<{ sideResultId: string | null }> {
    await this.requireGolfScoredEvent(sportEventId);
    const entry = await this.deps.field.findById(sportEventParticipantId);
    if (!entry || entry.sportEventId !== sportEventId) {
      throw new StrokePlayResultError(
        `Field row ${sportEventParticipantId} is not on sport event ${sportEventId}.`,
        'EVENT_PARTICIPANT_NOT_FOUND',
        404,
      );
    }
    const round = read?.round.roundNumber === roundNumber ? read.round : await this.requireRound(sportEventId, roundNumber);
    const existing = (await this.deps.fieldGames.findResults(sportEventId))
      .find((result) => result.sportEventParticipantId === sportEventParticipantId && result.roundNumber === roundNumber);
    const before = existing ? roundValuesOf(existing) : null;
    const strokes = patch.strokes ?? before?.strokes ?? undefined;
    const scoreToPar = patch.scoreToPar ?? before?.scoreToPar;
    if (strokes === undefined || scoreToPar === undefined) {
      throw new StrokePlayResultError(
        `Golfer ${sportEventParticipantId} has no round ${roundNumber} on sport event ${sportEventId}; creating it needs both strokes and scoreToPar.`,
        'ROUND_VALUES_REQUIRED',
        422,
      );
    }
    const thru = patch.thru !== undefined ? patch.thru : before?.thru ?? null;
    requireThruWithinRound(round, patch.thru ?? null);
    const { wrote, results, sideResults } = await this.writeRounds(sportEventId, [{
      sportEventParticipantId,
      round,
      strokes,
      scoreToPar,
      thru,
      status: patch.status !== undefined ? patch.status : before?.status ?? null,
      // Left out, the golfer's cut and the round's finish keep what is stored.
      missedCut: patch.missedCut ?? null,
      completedAt: patch.completedAt ? new Date(patch.completedAt) : null,
    }], { direct: { source, at: this.deps.now() }, settled: read?.settled ?? null });
    await this.deps.derivations.afterWrite([sportEventId], wrote, [], results);
    const written = sideResults.find((each) => each.sportEventParticipantId === sportEventParticipantId && each.roundNumber === roundNumber);
    return { sideResultId: written?.sideResultId ?? null };
  }

  /**
   * A root admin's round for one golfer, where an override of it is (#3284): the side of the round's
   * FIELD Game, written whole through the same write as every round, in the admin's name. What
   * the admin's entry and an override's actions write. A null round clears it (the removal of a
   * fill, the golfer having had no round): the side keeps its row, which the override is keyed by,
   * with no strokes, to par, holes or status, and a round with no strokes is one the golfer has not
   * played. A FEED source writes the feed's round a removed correction held out, as the feed's
   * (#3502). 404 EVENT_PARTICIPANT_NOT_FOUND for a side the Game does not have.
   */
  async correctRound(sportEventId: string, at: { gameId: string; sideNumber: number }, round: StrokePlayRound | null, source: FactSource, when: Date): Promise<void> {
    const result = (await this.deps.fieldGames.findResultsOfGames([at.gameId])).find((each) => each.sideNumber === at.sideNumber);
    if (result === undefined) {
      throw new StrokePlayResultError(`FIELD Game ${at.gameId} of sport event ${sportEventId} has no side ${String(at.sideNumber)}.`, 'EVENT_PARTICIPANT_NOT_FOUND', 404);
    }
    const eventRound = await this.requireRound(sportEventId, result.roundNumber);
    requireThruWithinRound(eventRound, round?.thru ?? null);
    const { wrote, results } = await this.writeRounds(sportEventId, [{
      sportEventParticipantId: result.sportEventParticipantId,
      round: eventRound,
      strokes: round?.strokes ?? null,
      scoreToPar: round?.scoreToPar ?? null,
      thru: round?.thru ?? null,
      status: round?.status ?? null,
      // The round's fact holds neither: the golfer's cut and the round's finish keep what is stored.
      missedCut: null,
      completedAt: null,
    }], { direct: { source, at: when } });
    await this.deps.derivations.afterWrite([sportEventId], wrote, [], results);
  }

  /**
   * A stroke-play event's round as its call-off reads it (#3700, `RoundCallOffOwner`): its FIELD
   * Game and status, or none yet for a round never played, which the call-off creates CANCELLED as
   * the feed's call-off of the tournament does. Refused with MATCH_ALREADY_PLAYED once the round is
   * under way or finished: a round with strokes in it is scored, not called off. No write. 422
   * EVENT_SCORING_FAMILY_MISMATCH as `requireGolfScoredEvent`; 422 ROUND_BEYOND_SCHEDULE for a round
   * the event does not have.
   */
  async roundToCallOff(sportEventId: string, roundNumber: number): Promise<RoundCallOffPlan> {
    await this.requireGolfScoredEvent(sportEventId);
    await this.requireRound(sportEventId, roundNumber);
    const game = (await this.deps.fieldGames.findRoundGames([sportEventId])).find((each) => each.roundNumber === roundNumber);
    if (game === undefined) return { refusal: null, games: [{ gameId: null, status: MATCH_INITIAL_STATUS }] };
    if (game.status !== MatchStatus.CANCELLED && !isMatchUnplayed(game.status)) {
      return { refusal: { code: 'MATCH_ALREADY_PLAYED', status: 409, message: `Round ${String(roundNumber)} is under way or finished: a round with strokes in it cannot be called off.` }, games: null };
    }
    return { refusal: null, games: [{ gameId: game.gameId, status: game.status }] };
  }

  /**
   * Calls off one round of a stroke-play event (#3700): its FIELD Game CANCELLED, created where the
   * round has none, through the one write of the event's rounds, so the event's standing and every
   * contest leave the round out (`isRoundCalledOff`) and every golfer is totalled again. Refuses as
   * `roundToCallOff`. Answers the round's Game.
   */
  async callOffRound(sportEventId: string, roundNumber: number, source: FactSource, at: Date): Promise<{ gameIds: readonly string[] }> {
    // The event's lock before the round is read (#3113), as the synced path takes it: the write below takes it again in the same unit.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const plan = await this.roundToCallOff(sportEventId, roundNumber);
    if (plan.games === null) {
      this.deps.logger?.warn({ sportEventId, roundNumber, code: plan.refusal.code }, 'Refused to call off a round');
      throw new StrokePlayResultError(plan.refusal.message, plan.refusal.code, plan.refusal.status);
    }
    await this.writeRoundStatus(sportEventId, roundNumber, MatchStatus.CANCELLED, source, at);
    const game = (await this.deps.fieldGames.findRoundGames([sportEventId])).find((each) => each.roundNumber === roundNumber);
    if (game === undefined) throw new Error(`Round ${String(roundNumber)} of sport event ${sportEventId} has no FIELD Game after its call-off wrote one.`);
    this.deps.logger?.info({ sportEventId, roundNumber }, 'Called off a round');
    return { gameIds: [game.gameId] };
  }

  /**
   * One round's FIELD Game status as a root admin's GAME_STATUS fact holds it (#3700): what a removed
   * correction of a round's call-off writes back, through the one write of the event's rounds. 404
   * BRACKET_MATCH_NOT_FOUND for a Game that is no round's of the event.
   */
  async writeGameStatus(sportEventId: string, gameId: string, status: MatchStatus, source: FactSource, at: Date): Promise<void> {
    const game = (await this.deps.fieldGames.findRoundGames([sportEventId])).find((each) => each.gameId === gameId);
    if (game === undefined) throw new StrokePlayResultError(`Sport event ${sportEventId} has no round of FIELD Game ${gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
    await this.writeRoundStatus(sportEventId, game.roundNumber, status, source, at);
  }

  private async writeRoundStatus(sportEventId: string, roundNumber: number, status: MatchStatus, source: FactSource, at: Date): Promise<void> {
    const { wrote, results } = await this.writeRounds(sportEventId, [], { roundStatus: { roundNumber, status }, direct: { source, at } });
    await this.deps.derivations.afterWrite([sportEventId], wrote, [], results);
  }

  /** The event's round of this number; an admin cannot score a round the event does not have (#375). */
  private async requireRound(sportEventId: string, roundNumber: number): Promise<SportEventRound> {
    const round = (await this.deps.rounds.findBySportEvent(sportEventId)).find((candidate) => candidate.roundNumber === roundNumber);
    if (round === undefined) {
      throw new StrokePlayResultError(
        `Sport event ${sportEventId} has no round ${roundNumber}.`,
        'ROUND_BEYOND_SCHEDULE',
        422,
      );
    }
    return round;
  }

  /**
   * The event an admin golf score is for, refused with 422 EVENT_SCORING_FAMILY_MISMATCH when
   * its sport's scoring family does not keep golf round scores: writing golf results onto it
   * would leave results its leaderboard never reads. Null when there is no such event; the
   * handler has already answered 404 for that. A root admin's entry asks it first, before it
   * reads or locks anything for a round (#3284).
   */
  async requireGolfScoredEvent(sportEventId: string): Promise<SportEvent | null> {
    const event = await this.deps.events.findById(sportEventId);
    if (event && !this.deps.storesGolfRoundScores(event)) {
      this.deps.logger?.warn({ sportEventId, sport: event.sport }, 'Refused golf round scores for an event whose scoring family does not keep them');
      throw new StrokePlayResultError(
        `Sport event ${sportEventId} is a ${event.sport} event, whose scoring family does not keep golf round scores.`,
        'EVENT_SCORING_FAMILY_MISMATCH',
        422,
      );
    }
    return event;
  }
}

function roundKey(sportEventParticipantId: string, roundNumber: number): string {
  return JSON.stringify([sportEventParticipantId, roundNumber]);
}

/**
 * A golfer's round as its side result: a finished round (completed, or completed and then cut on)
 * is FINISHED with every hole of the round thru; a cut is the standing's, never the round's.
 */
function sideWriteOf(write: RoundWrite): FieldSideWrite {
  const { status } = write;
  const holes = write.round.slot.periods?.count ?? null;
  return {
    sportEventParticipantId: write.sportEventParticipantId,
    score: write.strokes,
    scoreToPar: write.scoreToPar,
    periodsCompleted: write.thru ?? (status === GameSideStatus.FINISHED ? holes : null),
    position: null,
    startPosition: null,
    status,
  };
}

/** A stored round as the admin preview shows it. */
function roundValuesOf(result: FieldSideResult): GolfRoundValues {
  return { strokes: result.score, scoreToPar: result.scoreToPar ?? 0, thru: result.periodsCompleted, status: result.status };
}

/** Each round the write changes: its Game is COMPLETED once every golfer in it has finished, at the latest finish sent, else when it was completed already. */
function gameWritesOf(changed: readonly RoundWrite[], merged: ReadonlyArray<FieldSideWrite & { roundNumber: number }>, stored: readonly FieldSideResult[], asOf: Date): FieldGameWrite[] {
  const roundNumbers = [...new Set(changed.map((write) => write.round.roundNumber))];
  return roundNumbers.map((roundNumber) => {
    const inRound = changed.filter((write) => write.round.roundNumber === roundNumber);
    // A side with no strokes is a round its golfer has not played (one a root admin cleared): it does not hold the round open.
    const played = merged.filter((result) => result.roundNumber === roundNumber && result.score !== null);
    const finished = played.length > 0 && played.every((result) => result.status !== null);
    const lastFinish = inRound.reduce<Date | null>((last, write) => (write.completedAt !== null && (last === null || write.completedAt > last) ? write.completedAt : last), null);
    return {
      roundNumber,
      status: finished ? MatchStatus.COMPLETED : MatchStatus.IN_PROGRESS,
      // A finished round without a finish sent keeps the completion its Game has: a correction of a
      // golfer's strokes does not move when the round ended.
      completedAt: finished ? lastFinish ?? stored.find((result) => result.roundNumber === roundNumber)?.gameCompletedAt ?? asOf : null,
      sides: inRound.map(sideWriteOf),
    };
  });
}

/**
 * Every golfer's standing after the write. A named golfer's totals are the sums of their rounds
 * but those called off (`calledOff`, #3529: a called-off round counts for nobody, as in contest
 * scoring), and their status is their latest round's when the write names it (a missed cut
 * ELIMINATED, a withdrawal WITHDRAWN); the rest keep theirs. When the write calls a round off or
 * takes a call-off back (`everyGolfer`), every golfer with a round is totalled again.
 *
 * Places come from one source per write, chosen by whether the feed states them (#2352). When
 * the write carries the feed's places, each named golfer takes theirs ("T3" when shared), a
 * named golfer out of the event with none is unplaced, a named golfer still in it with none
 * yet (no position before the first tee time) keeps their stored place, and unnamed golfers keep
 * theirs too: a playoff the feed settled is never undone by a to-par tie. When it carries none (a test
 * event's admin scores), the whole field is ranked (#246) on to-par, lower is better, ties
 * shown as "T3", a withdrawn or cut golfer unranked. Either way it is decided here once per
 * write and no reader re-derives it.
 */
function standingWritesOf(
  writes: readonly RoundWrite[],
  merged: ReadonlyArray<FieldSideWrite & { roundNumber: number }>,
  standings: readonly FieldStanding[],
  asOf: Date,
  { calledOff, everyGolfer, keepPlaces }: {
    calledOff: ReadonlySet<number>;
    everyGolfer: boolean;
    /** The write states no place and the event's places are fed: each golfer keeps the place stored, none is worked out. */
    keepPlaces: boolean;
  },
): FieldStandingWrite[] {
  const named = new Set(writes.map((write) => write.sportEventParticipantId));
  const totalled = everyGolfer ? new Set([...named, ...merged.map((result) => result.sportEventParticipantId)]) : named;
  const byEntry = new Map<string, FieldStandingWrite>(standings.map((standing) => [standing.sportEventParticipantId, { ...standing, asOf: standing.asOf ?? asOf }]));
  for (const entryId of totalled) {
    // The rounds the golfer has played: a cleared one, with no strokes, is none of them.
    const rounds = merged.filter((result) => result.sportEventParticipantId === entryId && result.score !== null);
    const counted = rounds.filter((result) => !calledOff.has(result.roundNumber));
    const latestRound = latestParticipantRound(rounds, (result) => result);
    const latestWrite = writes.find((write) => write.sportEventParticipantId === entryId && write.round.roundNumber === latestRound?.roundNumber);
    const before = byEntry.get(entryId);
    byEntry.set(entryId, {
      sportEventParticipantId: entryId,
      position: before?.position ?? null,
      displayPosition: before?.displayPosition ?? null,
      status: latestWrite ? standingStatusOf(latestWrite, before?.status ?? null) : before?.status ?? ParticipantStandingStatus.IN_PROGRESS,
      asOf,
      total: counted.reduce((sum, result) => sum + (result.score ?? 0), 0),
      scoreToPar: counted.reduce((sum, result) => sum + (result.scoreToPar ?? 0), 0),
    });
  }
  const isOut = (standing: FieldStandingWrite): boolean => (
    standing.status === ParticipantStandingStatus.WITHDRAWN || standing.status === ParticipantStandingStatus.ELIMINATED
  );
  const feedPlaces = new Map(writes.flatMap((write) => (write.place === undefined ? [] : [[write.sportEventParticipantId, write.place] as const])));
  if (feedPlaces.size > 0 || keepPlaces) {
    return [...byEntry.values()].map((standing) => {
      const place = feedPlaces.get(standing.sportEventParticipantId);
      if (place) return { ...standing, ...scoreRankOf(place.position, place.tied) };
      return named.has(standing.sportEventParticipantId) && isOut(standing) ? { ...standing, position: null, displayPosition: null } : standing;
    });
  }
  const { direction } = PARTICIPANT_SCORING_DEFINITIONS.STROKES_TO_PAR_TOTAL;
  const rankedScore = (standing: FieldStandingWrite): number | null => (isOut(standing) ? null : standing.scoreToPar);
  const sorted = [...byEntry.values()].sort((left, right) =>
    compareScores(direction, rankedScore(left), rankedScore(right))
    || left.sportEventParticipantId.localeCompare(right.sportEventParticipantId),
  );
  const ranks = rankSortedScores(sorted.map(rankedScore));
  return sorted.map((standing, index) => ({ ...standing, ...ranks[index] }));
}

/**
 * A golfer's standing after the round the write names last: cut, withdrawn, done, or still playing.
 * A write that says nothing of the cut (an admin's round) keeps a cut the standing holds.
 */
function standingStatusOf(write: Pick<RoundWrite, 'status' | 'missedCut'>, before: ParticipantStandingStatus | null): ParticipantStandingStatus {
  if (write.missedCut ?? before === ParticipantStandingStatus.ELIMINATED) {
    return ParticipantStandingStatus.ELIMINATED;
  }
  switch (write.status) {
    case null:
      return ParticipantStandingStatus.IN_PROGRESS;
    case GameSideStatus.FINISHED:
      return ParticipantStandingStatus.COMPLETE;
    case GameSideStatus.DID_NOT_FINISH:
    case GameSideStatus.DISQUALIFIED:
    case GameSideStatus.DID_NOT_START:
      return ParticipantStandingStatus.WITHDRAWN;
  }
}

/** The values a side result is compared and reported on. */
function comparableSide(side: FieldSideWrite): Record<string, unknown> {
  return { sportEventParticipantId: side.sportEventParticipantId, strokes: side.score, scoreToPar: side.scoreToPar, thru: side.periodsCompleted, status: side.status };
}

/**
 * Whether a round is the one stored: its strokes, score to par, holes thru and status, the round
 * fact's own values (STROKE_PLAY_ROUND). The one comparison of a round: the writer's (`writeRounds`)
 * and a refused batch's count (`countRoundsDiffering`, #3798) both ask it.
 */
function sameSide(before: FieldSideWrite, after: FieldSideWrite): boolean {
  return JSON.stringify(comparableSide(before)) === JSON.stringify(comparableSide(after));
}

/**
 * The values a standing is compared and reported on. `asOf` is left out: it would advance on
 * every poll while what a member sees has not moved.
 */
function comparableStanding(standing: Omit<FieldStandingWrite, 'asOf'>): Record<string, unknown> {
  return {
    sportEventParticipantId: standing.sportEventParticipantId,
    eventScoreToPar: standing.scoreToPar,
    eventStrokes: standing.total,
    status: standing.status,
    position: standing.position,
    displayPosition: standing.displayPosition,
  };
}

function sameStanding(before: FieldStanding, after: FieldStandingWrite): boolean {
  return JSON.stringify(comparableStanding(before)) === JSON.stringify(comparableStanding(after));
}

/**
 * Refuses holes completed past the round's last (#375, #2047): a round's holes are its slot's
 * periods, eighteen for a golf tournament, and playoff holes are no part of a round. A round
 * whose slot keeps no score by period has no bound.
 */
function requireThruWithinRound(round: SportEventRound, thru: number | null): void {
  const holes = round.slot.periods?.count;
  if (thru !== null && holes !== undefined && thru > holes) {
    throw new StrokePlayResultError(`Round ${round.roundNumber} has ${holes} holes, so ${thru} holes cannot be completed.`, 'ROUND_THRU_BEYOND_HOLES', 422);
  }
}

function golfRoundValuesEqual(before: GolfRoundValues, after: GolfRoundValues): boolean {
  return before.strokes === after.strokes
    && before.scoreToPar === after.scoreToPar
    && before.thru === after.thru
    && before.status === after.status;
}

const STROKE_PLAY_ROUND = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.STROKE_PLAY_ROUND];

/** Who writes a round by hand: a root admin, on a synced event or a test one. */
type HandSource = Exclude<FactSource, { kind: 'FEED' }>;

/** What a feed write did to the overrides of the rounds it met. */
interface OverridesMet {
  /** The stored rounds the write leaves as they are: the admin's value stands, or the feed agrees with it. */
  heldOut: Set<string>;
  effects: AdminOverrideSyncEffect[];
  flags: AdminOverrideFlagRaise[];
  rows: SyncWriteDetailRow[];
}

const NO_OVERRIDES_MET: OverridesMet = { heldOut: new Set(), effects: [], flags: [], rows: [] };

const GAME_STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS];

/** What a feed write did to the overrides of its rounds' statuses (#3700): the rounds it leaves as the admin entered them, with the rest. */
type RoundStatusesMet = OverridesMet & { heldRounds: ReadonlySet<number> };

const NO_ROUND_STATUSES_MET: RoundStatusesMet = { ...NO_OVERRIDES_MET, heldRounds: new Set() };

/**
 * The feed's status for each round whose FIELD Game a root admin's GAME_STATUS override stands on
 * (#3700), decided by `decideAutoWrite` against the Game as stored. The feed states a round's status
 * by sending its golfers' rounds (as `gameWritesOf` reads them, over the round's stored results) or
 * by calling the tournament off (CANCELLED, for a round not yet decided or one the admin cancelled);
 * a round the feed says nothing of this tick is not decided. A round the decision keeps is held out.
 */
function decideRoundStatuses(
  sent: readonly RoundWrite[],
  stored: readonly FieldSideResult[],
  roundGames: readonly FieldRoundGame[],
  standing: readonly StandingAdminOverride[],
  { cancelled, providerCode, asOf }: { cancelled: boolean; providerCode: ProviderCode; asOf: Date },
): RoundStatusesMet {
  const met = { heldOut: new Set<string>(), effects: [] as AdminOverrideSyncEffect[], flags: [] as AdminOverrideFlagRaise[], rows: [] as SyncWriteDetailRow[], heldRounds: new Set<number>() };
  for (const override of standing) {
    const game = roundGames.find((each) => each.gameId === override.subjectId);
    if (game === undefined) continue;
    const inRound = sent.filter((write) => write.round.roundNumber === game.roundNumber);
    const mergedOfRound = new Map<string, FieldSideWrite & { roundNumber: number }>(stored.filter((result) => result.roundNumber === game.roundNumber).map((result) => [result.sportEventParticipantId, result]));
    for (const write of inRound) mergedOfRound.set(write.sportEventParticipantId, { ...sideWriteOf(write), roundNumber: game.roundNumber });
    const incoming = inRound.length > 0
      ? gameWritesOf(inRound, [...mergedOfRound.values()], stored, asOf)[0]?.status ?? null
      : cancelled && (!isMatchDecided(game.status) || game.status === MatchStatus.CANCELLED) ? MatchStatus.CANCELLED : null;
    if (incoming === null) continue;
    const outcome = decideAutoWrite(GAME_STATUS, override, game.status, incoming);
    if (outcome.effect !== null) met.effects.push(outcome.effect);
    if (outcome.flag !== null) met.flags.push({ overrideId: override.id, flag: outcome.flag });
    if (outcome.decision === AutoWriteDecision.KEEP_ENTRY) met.heldRounds.add(game.roundNumber);
    met.rows.push({
      id: override.id, entityType: SyncWriteSubject.ADMIN_OVERRIDE, providerCode, internalId: game.gameId,
      before: { status: game.status }, after: { status: incoming }, disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    });
  }
  return met;
}

/** The overrides of two parts of one write, as one: what the write does to each, its flags and its change rows. */
function mergeOverridesMet(a: OverridesMet, b: OverridesMet): OverridesMet {
  if (b === NO_OVERRIDES_MET) return a;
  return { heldOut: new Set([...a.heldOut, ...b.heldOut]), effects: [...a.effects, ...b.effects], flags: [...a.flags, ...b.flags], rows: [...a.rows, ...b.rows] };
}

/** The events this service writes: every one is scored by stroke play. */
const STROKE_PLAY_EVENT = { scoringFamily: ScoringFamily.STROKE_PLAY } as const;

const FIELD_ROW_PLACE = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_PLACE];

/** A standing's place as the FIELD_ROW_PLACE fact holds it; null where it has none. The one reading of a standing as the fact. */
export function fieldRowPlaceOf(standing: Pick<FieldStanding, 'position' | 'displayPosition'>): FieldRowPlace | null {
  return standing.position === null || standing.displayPosition === null ? null : { position: standing.position, displayPosition: standing.displayPosition };
}

/**
 * Each standing as the write leaves it, with the places root admins' overrides stand on held
 * (#3284; rules/domain-model-conventions-rules.md §17 *A fed value and an admin's override*):
 * `standing` is the event's standing place overrides, read under its lock with the write's other
 * overrides. A held place moves only by the feed's own stated place for its golfer, decided by
 * `decideAutoWrite` against the place as stored; a write that states none for the golfer (an
 * admin's round, or a feed run with no place for them yet) leaves it as stored, as does one that
 * works places out, since a worked-out place is never the feed's. What each decision does to its
 * override rides the write, its flag and change row going back to the publisher.
 */
function holdPlaces(
  standings: readonly FieldStandingWrite[],
  stored: readonly FieldStanding[],
  standing: readonly StandingAdminOverride[],
  writes: readonly (RoundWrite & { participantExternalId?: string })[],
  feed: { providerCode: ProviderCode } | undefined,
): { standings: FieldStandingWrite[]; met: OverridesMet } {
  if (standing.length === 0) return { standings: [...standings], met: NO_OVERRIDES_MET };
  const met: OverridesMet = { heldOut: new Set(), effects: [], flags: [], rows: [] };
  const storedByEntry = new Map(stored.map((each) => [each.sportEventParticipantId, each]));
  const held = standings.map((write) => {
    const override = standing.find((each) => each.subjectId === write.sportEventParticipantId);
    const before = storedByEntry.get(write.sportEventParticipantId);
    if (override === undefined || before === undefined) return write;
    const storedPlace = fieldRowPlaceOf(before);
    const keep = { ...write, position: before.position, displayPosition: before.displayPosition };
    const stated = feed === undefined ? undefined : writes.find((each) => each.sportEventParticipantId === write.sportEventParticipantId && each.place !== undefined);
    if (feed === undefined || stated?.place === undefined) return keep;
    const { position, displayPosition } = scoreRankOf(stated.place.position, stated.place.tied);
    const incoming: FieldRowPlace = { position, displayPosition };
    const outcome = decideAutoWrite(FIELD_ROW_PLACE, override, storedPlace, incoming);
    if (outcome.effect !== null) met.effects.push(outcome.effect);
    if (outcome.flag !== null) met.flags.push({ overrideId: override.id, flag: outcome.flag });
    met.rows.push({
      id: override.id,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE,
      providerCode: feed.providerCode,
      ...(stated.participantExternalId === undefined ? {} : { externalId: stated.participantExternalId }),
      internalId: write.sportEventParticipantId,
      before: { ...storedPlace },
      after: { ...incoming },
      disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    });
    const writesIncoming = outcome.decision === AutoWriteDecision.CLOSE_ENTRY_AND_WRITE || outcome.decision === AutoWriteDecision.WRITE;
    return writesIncoming ? { ...write, ...incoming } : keep;
  });
  return { standings: held, met };
}

/**
 * A golfer's round as the override fact holds it: its strokes, to par, holes thru and how it ended;
 * null where the side has no strokes yet. The one reading of a side as STROKE_PLAY_ROUND, for the
 * score sync's decision and the override's own reads alike.
 */
export function strokePlayRoundOf(side: Pick<FieldSideWrite, 'score' | 'scoreToPar' | 'periodsCompleted' | 'status'>): StrokePlayRound | null {
  return side.score === null || side.scoreToPar === null ? null : { strokes: side.score, scoreToPar: side.scoreToPar, thru: side.periodsCompleted, status: side.status };
}
