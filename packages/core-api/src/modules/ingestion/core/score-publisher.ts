/**
 * Score Publisher — the entry point for live-score updates from provider
 * adapters. Per plans/117 §10.3:
 *
 *   1. Validate the typed `LiveScoreResult` with Zod (malformed adapter
 *      payloads fail here, not inside the persistence path).
 *   2. Resolve provider-side `participantExternalId` to internal
 *      `SportEventParticipant.id` UUIDs.
 *   3. Skip the update unless the event is scheduled or in progress, and
 *      unless the event's scoring family accepts the batch's live-score
 *      category.
 *   4. Persist the batch through the event's scoring family, which writes
 *      its own result rows (stroke play: `StrokePlayResultService`).
 *
 * It used to emit a `live_score.persisted` event as a fourth step. Nothing
 * ever subscribed, so #261 removed the event bus with it: the persisted rows
 * are the outcome, and callers read those.
 */

import type { EventChange, EventDerivations } from '../../events/event-derivations';
import type { Clock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import { providerRowOf, type ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingReason, SyncWriteDisposition, SyncWriteSubject, eventTakesScores, SportEventStatus, isEventStanding } from '@poolmaster/shared/domain';
import type { LiveScoreTargetRead } from '@poolmaster/shared/db';
import type { SyncWriteDiagnostics } from './sync-write-diagnostics';
import { emptySyncWriteDiagnostics, summarizeSyncWriteRows } from './sync-write-diagnostics';
import type { ChampionshipYearFrozenRead } from '../../championship/year-open';
import type { AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import type { DomainEvents } from '../../domain-events';
import type { LiveScoreTargetEvent, LiveScoreWriteDeps, LiveScoreWritePorts, LiveScoreWriter, ScoringFamilyEvent, ScoringFamilyModule } from '../../scoring-families';
import type { ProviderLiveScores } from './provider-interface';
import { countLiveScoreUpdates } from './live-score-count';
import { LiveScoreValidationError, usableLiveScoresOf, type UsableLiveScores } from './usable-live-scores';

import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';

export interface LiveScorePublisherDeps {
  /** What the event's scoring family writes through (#3004); the publisher reads its event through `sportEvents`. */
  ports: LiveScoreWritePorts;
  /** Whether the event's championship year takes no change any more (#4017), read under the event's lock. */
  years: ChampionshipYearFrozenRead;
  providerCode: ProviderCode;
  /** The Provider row the event's feed scope joined (#3406): what its findings are raised against. */
  providerRowId: string;
  /** What follows the changes a family's writer makes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll' | 'collectResults'>;
  logger?: FastifyBaseLogger;
  /** Which scoring family scores an event, by its sport league's definition: the composition root passes the registry's. */
  scoringFamilyForEvent: (event: ScoringFamilyEvent) => ScoringFamilyModule;
  /** Where a feed participant no participant is mapped to is raised as a finding (#1999). */
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseUnmappedParticipants' | 'raiseOfProvider' | 'resolveOfEvent' | 'resolveOfEventValuesOfProvider' | 'resolveOfEventMatchesOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /** The clock a completed event's correction window is read against; the wall clock by default. */
  now: Clock;
  /**
   * The event's derived facts (#3111): run once after a batch that moved a status, in the batch's
   * own unit of work, never by the family's feed writers.
   */
  derivations: Pick<EventDerivations, 'afterWrite' | 'afterResults' | 'writeAndDerive'>;
}

export interface LiveScorePersistenceResult {
  updatesReturned: number;
  updatesPersisted: number;
  updatesSkipped: number;
  writeDiagnostics: SyncWriteDiagnostics;
  /**
   * What the write changed in each event it reached: a Match or Game's status moved, a Game
   * decided, placed or moved, or the feed's final word on the event recorded (#3111). The publisher
   * derives each such event once (`EventDerivations.writeAndDerive`); an empty list derives none.
   */
  changed: readonly EventChange[];
  /**
   * The feed's participant ids the write skipped because no participant is mapped to them
   * (#1999). The publisher raises an UNMAPPED_PARTICIPANT finding for each.
   */
  unmappedExternalIds?: readonly string[];
  /**
   * What the write found about the provider's own game ids (#2007): a re-issued id or a game moved
   * to this event. The publisher raises a finding of the kind on the event for each.
   */
  gameFindings?: readonly LiveScoreGameFinding[];
  /**
   * The provider's game ids whose finding of the kind the write found fixed (#2476): a final game
   * whose periods now fit it. The publisher resolves the event's OPEN finding of the kind for each.
   */
  resolvedGameFindings?: readonly LiveScoreGameFinding[];
  /** The series whose Games, as the feed states them, do not fit them (#3656): the publisher raises SERIES_GAMES_DO_NOT_FIT on each match. */
  seriesFindings?: readonly LiveScoreSeriesFinding[];
  /** The matches of the series the write counted and found fitting (#3656): the publisher resolves each one's open SERIES_GAMES_DO_NOT_FIT. */
  fitSeriesMatchIds?: readonly string[];
  /** The matches whose fed final the write refused, differing from the stored result (#3833): the publisher raises FEED_RESULT_NOT_APPLIED on each, with why. */
  refusedFinals?: readonly LiveScoreRefusedFinal[];
  /** The matches whose fed final the write wrote, or already held (#3833): the publisher resolves each one's open FEED_RESULT_NOT_APPLIED. */
  appliedFinalMatchIds?: readonly string[];
  /**
   * The root admin overrides the write met and flags (#3281): a correction the feed differs from,
   * a fill the feed replaced. The publisher raises each override's finding, or bumps it.
   */
  overrideFlags?: readonly AdminOverrideFlagRaise[];
  /** The overrides the write closed: the publisher resolves each one's open feed-disagrees finding. */
  closedOverrideIds?: readonly string[];
}

/** A provider game id the write raises a finding about, with its kind. */
export interface LiveScoreGameFinding {
  kind: typeof ProviderSyncFindingKind.GAME_ID_REISSUED | typeof ProviderSyncFindingKind.GAME_MOVED | typeof ProviderSyncFindingKind.GAME_MATCH_AMBIGUOUS
    | typeof ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE;
  /** The provider's game id. */
  providerValue: string;
}

/** A series whose Games do not fit it (#3656): its match, and how many of its Games the feed gives a result. */
export interface LiveScoreSeriesFinding {
  sportEventRoundMatchId: string;
  /** Its Games with a winner, with any the feed sends past its length. */
  decidedGames: number;
}

/** A match whose fed final the write refused (#3833): the match, and why, as the finding's reason. */
export interface LiveScoreRefusedFinal {
  sportEventRoundMatchId: string;
  reason: ProviderSyncFindingReason;
}

/** The event a live-score batch is for: the one its sync is about (#2182). */
export interface LiveScoreScope {
  sportEventId: string;
}

/** What a batch's write did, with the provider's rows it used and, in its change rows, those it could not. */
export interface PublishedLiveScores extends LiveScorePersistenceResult {
  /** How many of the provider's rows passed their check (`UsableLiveScores.usedRows`), whether or not the event took them. */
  usedRows: number;
}

/**
 * Checks a batch row by row and persists what reads into the event the sync is about (#4494). A row
 * that does not read is a FAILED change row, and the family's writer is told which they are; a
 * batch none of whose rows reads writes nothing. Returns event-side persistence diagnostics for
 * normalized round and standing rows; skipped provider rows are counted in
 * stats but are not written as fake diagnostic entities.
 */
export async function publishLiveScoreUpdate(
  result: ProviderLiveScores,
  scope: LiveScoreScope,
  deps: LiveScorePublisherDeps,
): Promise<PublishedLiveScores> {
  const usable = usableScoresOrThrow(result, deps);
  const { usedRows, failedRows } = usable;
  if (failedRows.length > 0) {
    deps.logger?.warn(
      { action: 'liveScore.publish.rowsFailed', data: { providerCode: deps.providerCode, sportEventId: scope.sportEventId, usedRows, failedRows: failedRows.map(({ externalId, error }) => ({ externalId, error })) } },
      'Set aside live-score rows that could not be read; the rest are written',
    );
  }
  const written = usedRows === 0 && failedRows.length > 0
    ? unwritten(countLiveScoreUpdates(usable.scores))
    : await persistUsable(usable, scope, deps);
  return {
    ...written,
    usedRows,
    ...(failedRows.length > 0 && { writeDiagnostics: summarizeSyncWriteRows([...failedRows, ...written.writeDiagnostics.rows]) }),
  };
}

function usableScoresOrThrow(result: ProviderLiveScores, deps: Pick<LiveScorePublisherDeps, 'providerCode' | 'logger'>): UsableLiveScores {
  try {
    return usableLiveScoresOf(result, deps.providerCode);
  } catch (error) {
    if (error instanceof LiveScoreValidationError) {
      deps.logger?.error(
        { action: 'liveScore.publish.validationFailed', data: { providerCode: deps.providerCode, issues: error.issues } },
        'Rejected LiveScoreResult that failed schema validation',
      );
    }
    throw error;
  }
}

/** What a batch answers that wrote nothing: every update skipped, and its change rows where it has any. */
function unwritten(updatesReturned: number, writeDiagnostics: SyncWriteDiagnostics = emptySyncWriteDiagnostics()): LiveScorePersistenceResult {
  return { updatesReturned, updatesPersisted: 0, updatesSkipped: updatesReturned, writeDiagnostics, changed: [] };
}

/** Writes a batch's checked rows into the event, where the event takes them. */
async function persistUsable(
  usable: UsableLiveScores,
  scope: LiveScoreScope,
  deps: LiveScorePublisherDeps,
): Promise<LiveScorePersistenceResult> {
  const validated: LiveScoreResult = usable.scores;
  const updatesReturned = countLiveScoreUpdates(validated);

  // The event the sync is about (#2182), never one re-found by the provider's id for it: one
  // provider event can reach several competitions' events (#2154). With its league and sport,
  // through its Season, then the per-category persistence path.
  // The event's lock first (#3005): whether the event takes scores is decided on its status, which
  // a root admin's write and the event's own writers change under this lock, so it is read under
  // it. The family's writer takes the same lock again, at no cost, as its own first step.
  await deps.ports.sportEvents.lockForWrite([scope.sportEventId]);
  const sportEvent = await deps.ports.sportEvents.findLiveScoreTarget(scope.sportEventId);
  if (!sportEvent) {
    deps.logger?.warn(
      {
        action: 'liveScore.publish.unknownSportEvent',
        data: { providerCode: deps.providerCode, sportEventId: scope.sportEventId, category: validated.category },
      },
      'Skipping live-score persistence — the event the sync is about is gone',
    );
    // The WARN above is the diagnostic record.
    return unwritten(updatesReturned);
  }

  // A championship year that is closing or settled takes no result (#4017), whatever the event's own
  // window says: nothing is written, the run's row says why, and a result that differs is raised.
  if (await deps.years.isFrozen({ sportEventId: sportEvent.id })) {
    deps.logger?.warn(
      { action: 'liveScore.publish.championshipYearClosed', data: { providerCode: deps.providerCode, sportEventId: sportEvent.id, updatesReturned } },
      'Skipping live-score persistence — the event\'s championship year is closing or settled',
    );
    await raiseUnwrittenResults(deps, sportEvent, validated, ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED);
    return unwritten(updatesReturned, summarizeSyncWriteRows([{ entityType: SyncWriteSubject.SPORT_EVENT, disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode: deps.providerCode, internalId: sportEvent.id }]));
  }

  // A live score is accepted while its event takes scores (`eventTakesScores`): scheduled, since the
  // feed's first score starts it (#2013); in progress; completed within its provider's correction
  // window (#2640), where the writers store a correction and raise it on a settled slot; and a draft
  // that plays only rounds of games (#3278), whose slots follow its Games while it stays a draft.
  // Any other draft is not released.
  if (!eventTakesScores(scoresWindowOf(sportEvent), deps.now())) {
    deps.logger?.warn(
      {
        action: 'liveScore.publish.eventNotInProgress',
        data: { providerCode: deps.providerCode, sportEventId: sportEvent.id, status: sportEvent.status },
      },
      'Skipping live-score persistence — the event takes no scores now',
    );
    if (sportEvent.status === SportEventStatus.COMPLETED) await raiseUnwrittenResults(deps, sportEvent, validated, ProviderSyncFindingReason.RESULTS_DIFFER_FROM_STORED);
    return unwritten(updatesReturned);
  }

  // The event's scoring family writes the batch into its own result rows (#606), and only a
  // batch of the one category it accepts: a family entered by an admin accepts none.
  const writer = deps.scoringFamilyForEvent({
    sport: sportEvent.sport,
    scoringFamily: sportEvent.scoringFamily,
  }).liveScores;
  const acceptedCategory = writer?.category ?? null;
  const target: LiveScoreTargetEvent = { id: sportEvent.id, fieldSource: sportEvent.fieldSource };
  const write = writer === null ? null : writeFor(writer, deps, target, usable);
  if (write === null) {
    deps.logger?.warn(
      {
        action: 'liveScore.publish.categoryNotAccepted',
        data: {
          providerCode: deps.providerCode,
          sportEventId: sportEvent.id,
          sport: sportEvent.sport,
          category: validated.category,
          acceptedCategory,
        },
      },
      'Skipping live-score persistence — the event\'s scoring family does not accept this live-score category',
    );
    return unwritten(updatesReturned);
  }
  // What the batch changed is derived once per event it reached (#3111), never once per game it
  // decided, in the batch's unit of work: a derivation that fails takes the batch back with it,
  // and the next tick writes both. The event's write step is that one unit (#3501): the
  // overrides read under the event's lock, the values, and the overrides closed or flagged with
  // their findings, so no root admin's action comes between them. The provider's fetch is done.
  return deps.derivations.writeAndDerive(async () => {
    const written = await write();
    await raiseFindingsOfWrite(deps, sportEvent, written);
    return written;
  });
}

/**
 * The findings a batch's write raised or resolved, in its unit of work. They are not swallowed
 * (#3069): a finding write that fails takes the batch's scores back with it, fails the batch and
 * its run, and the run retries.
 */
async function raiseFindingsOfWrite(deps: LiveScorePublisherDeps, sportEvent: Pick<LiveScoreTargetRead, 'id' | 'sportLeagueId'>, written: LiveScorePersistenceResult): Promise<void> {
  await deps.findings.raiseUnmappedParticipants({
    sportLeagueId: sportEvent.sportLeagueId,
    provider: providerRowOf(deps),
    participants: (written.unmappedExternalIds ?? []).map((externalId) => ({ externalId, name: null })),
  });
  await deps.findings.raiseOfProvider(providerRowOf(deps), [
    ...(written.gameFindings ?? []).map((finding) => ({
      ...finding,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: sportEvent.sportLeagueId,
      sportEventId: sportEvent.id,
      providerValueName: null,
    })),
    ...(written.seriesFindings ?? []).map(({ sportEventRoundMatchId, decidedGames }) => ({
      kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: sportEvent.sportLeagueId,
      sportEventId: sportEvent.id,
      sportEventRoundMatchId,
      providerValue: null,
      providerValueName: null,
      reasonCount: decidedGames,
    })),
    // A fed final the write did not take, on its match (#3833): the stored result stands, and this says so.
    ...(written.refusedFinals ?? []).map(({ sportEventRoundMatchId, reason }) => ({
      kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: sportEvent.sportLeagueId,
      sportEventId: sportEvent.id,
      sportEventRoundMatchId,
      providerValue: null,
      providerValueName: null,
      reason,
    })),
  ]);
  const resolved = written.resolvedGameFindings ?? [];
  for (const kind of new Set(resolved.map((finding) => finding.kind))) {
    await deps.findings.resolveOfEventValuesOfProvider(providerRowOf(deps), {
      kind,
      sportLeagueId: sportEvent.sportLeagueId,
      sportEventId: sportEvent.id,
      providerValues: resolved.filter((finding) => finding.kind === kind).map((finding) => finding.providerValue),
    });
  }
  await deps.findings.resolveOfEventMatchesOfProvider(providerRowOf(deps), {
    kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT,
    sportLeagueId: sportEvent.sportLeagueId,
    sportEventId: sportEvent.id,
    sportEventRoundMatchIds: written.fitSeriesMatchIds ?? [],
  });
  // A match whose fed final the write took, or already held, no longer has a final refused (#3833).
  const applied = written.appliedFinalMatchIds ?? [];
  if (applied.length > 0) {
    await deps.findings.resolveOfEventMatchesOfProvider(providerRowOf(deps), {
      kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED,
      sportLeagueId: sportEvent.sportLeagueId,
      sportEventId: sportEvent.id,
      sportEventRoundMatchIds: applied,
    });
  }
  await deps.findings.raiseOverrideFlags({
    sportLeagueId: sportEvent.sportLeagueId,
    sportEventId: sportEvent.id,
    flags: written.overrideFlags ?? [],
  });
  await deps.findings.resolveOfClosedOverrides(written.closedOverrideIds ?? []);
}

/**
 * The family writer's write of this batch, or null when the writer takes another category. Each
 * pair is narrowed together, so a writer is only ever handed the result it is typed for.
 */
/**
 * A batch refused for a completed event past its correction window (#3798, RESULTS_DIFFER_FROM_STORED),
 * or for an event whose championship year is closing or settled (#4017, CHAMPIONSHIP_YEAR_CLOSED), is
 * a late correction: nothing of it is written (#2640), and where its scoring family finds a result that differs from
 * the stored one (`differsFromStored`, the writer's own comparison) it is raised as
 * FEED_RESULT_NOT_APPLIED on the event alone (a match's refused final is raised on its match by
 * the write, #3833), with how many differ; one that agrees resolves it, so
 * a root admin's correction to the feed's values ends it at the feed's next send. A cancelled
 * event's or an unreleased draft's batch is no correction and raises nothing. Only a pushed or
 * on-load provider's batch gets here: a pulled sync fetches no scores past the window. The read is
 * on these refused paths alone.
 */
async function raiseUnwrittenResults(
  deps: LiveScorePublisherDeps,
  sportEvent: LiveScoreTargetRead,
  result: LiveScoreResult,
  reason: typeof ProviderSyncFindingReason.RESULTS_DIFFER_FROM_STORED | typeof ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED,
): Promise<void> {
  if (!isEventStanding(sportEvent)) return;
  const writer = deps.scoringFamilyForEvent({ sport: sportEvent.sport, scoringFamily: sportEvent.scoringFamily }).liveScores;
  const differs = writer === null ? null : differsFor(writer, deps, { id: sportEvent.id, fieldSource: sportEvent.fieldSource }, result);
  if (differs === null) return;
  const count = await differs();
  const at = { kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: sportEvent.sportLeagueId, sportEventId: sportEvent.id };
  if (count === 0) {
    await deps.findings.resolveOfEvent(at);
    return;
  }
  deps.logger?.warn(
    { action: 'liveScore.publish.lateCorrection', data: { providerCode: deps.providerCode, sportEventId: sportEvent.id, reason, differing: count } },
    'Raised a feed correction the event takes no more: its results differ from the stored ones, and none is written',
  );
  await deps.findings.raiseOfProvider(providerRowOf(deps), [{ ...at, severity: ProviderSyncFindingSeverity.WARNING, providerValue: null, providerValueName: null, reason, reasonCount: count }]);
}

/** The family's count of a refused batch's results that differ, for a batch of the category it accepts; null for any other. */
function differsFor(
  writer: LiveScoreWriter,
  deps: LiveScoreWriteDeps,
  event: LiveScoreTargetEvent,
  result: LiveScoreResult,
): (() => Promise<number>) | null {
  if (writer.category === 'GOLF' && result.category === 'GOLF') return () => writer.differsFromStored(deps, event, result);
  if (writer.category === 'GAME' && result.category === 'GAME') return () => writer.differsFromStored(deps, event, result);
  if (writer.category === 'RACE' && result.category === 'RACE') return () => writer.differsFromStored(deps, event, result);
  return null;
}

function writeFor(
  writer: LiveScoreWriter,
  deps: LiveScoreWriteDeps,
  event: LiveScoreTargetEvent,
  usable: UsableLiveScores,
): (() => Promise<LiveScorePersistenceResult>) | null {
  if (writer.category === 'GOLF' && usable.category === 'GOLF') return () => writer.persist(deps, event, usable.scores, usable.unread);
  if (writer.category === 'GAME' && usable.category === 'GAME') return () => writer.persist(deps, event, usable.scores, usable.unread);
  if (writer.category === 'RACE' && usable.category === 'RACE') return () => writer.persist(deps, event, usable.scores, usable.unread);
  return null;
}

/**
 * The parts of an event `eventTakesScores` reads: its status and its slots' kinds, and for a
 * completed one when it is over by (`sportEventEndsBy`, #3570) and its provider's correction window. A completed event with no stored end
 * has no window.
 */
function scoresWindowOf(event: Pick<LiveScoreTargetRead, 'status' | 'endsBy' | 'syncCorrectionHours' | 'holdsUndecidedGame' | 'slotDefinitions'>) {
  const { status, slotDefinitions, holdsUndecidedGame } = event;
  if (status !== SportEventStatus.COMPLETED || event.endsBy === null) return { status, slotDefinitions, holdsUndecidedGame };
  return { status, slotDefinitions, holdsUndecidedGame, endsBy: event.endsBy, ...(event.syncCorrectionHours !== null && { syncCorrectionHours: event.syncCorrectionHours }) };
}
