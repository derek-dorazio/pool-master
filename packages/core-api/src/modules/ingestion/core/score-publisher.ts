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

import { PrismaCompetitionFieldSource, type PrismaClient } from '@prisma/client';
import type { Clock } from '../../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import {
  LiveScoreResultSchema,
  type LiveScoreResult,
} from '@poolmaster/shared/dto';
import { CompetitionFieldSource, JobErrorType, type ProviderSyncFindingKind, ProviderSyncFindingSeverity, eventTakesScores, SportEventStatus } from '@poolmaster/shared/domain';
import { SYNC_PROVIDER_SELECT, syncCorrectionHoursOf, type SyncProviderRow } from '../../../adapters/prisma-sync-provider';
import type { SyncWriteDiagnostics } from './sync-write-diagnostics';
import { emptySyncWriteDiagnostics } from './sync-write-diagnostics';
import type { AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import type { DomainEvents } from '../../domain-events';
import type { LiveScoreTargetEvent, LiveScoreWriteDeps, LiveScoreWritePorts, LiveScoreWriter, ScoringFamilyEvent, ScoringFamilyModule } from '../../scoring-families';
import { countLiveScoreUpdates } from './live-score-count';

import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { EventFieldCache } from '../../events/event-field-cache';

export class LiveScoreValidationError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.BAD_DATA;

  constructor(reason: string, public readonly issues: unknown) {
    super(`LiveScoreResult failed Zod validation: ${reason}`);
    this.name = 'LiveScoreValidationError';
  }
}

export interface LiveScorePublisherDeps {
  /** The publisher's own read of the event, on the client until #3004's B4c moves it behind a port. */
  prisma: PrismaClient;
  /** What the event's scoring family writes through (#3004). */
  ports: LiveScoreWritePorts;
  providerId: string;
  /** What follows the changes a family's writer makes (#1946): the app's one map. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>;
  logger?: FastifyBaseLogger;
  /** Which scoring family scores an event, by its sport league's definition: the composition root passes the registry's. */
  scoringFamilyForEvent: (event: ScoringFamilyEvent) => ScoringFamilyModule;
  /** The event fields this container read lately: an event's is forgotten once its scores are written (#1163). */
  fieldCache?: Pick<EventFieldCache, 'forget'>;
  /** Where a feed participant no participant is mapped to is raised as a finding (#1999). */
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseUnmappedParticipants' | 'raiseOfSource' | 'resolveOfEventValuesOfSource' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /** The clock a completed event's correction window is read against; the wall clock by default. */
  now: Clock;
}

export interface LiveScorePersistenceResult {
  updatesReturned: number;
  updatesPersisted: number;
  updatesSkipped: number;
  writeDiagnostics: SyncWriteDiagnostics;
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

/** The event a live-score batch is for: the one its sync is about (#2182). */
export interface LiveScoreScope {
  sportEventId: string;
}

/**
 * Validate and persist into the event the sync is about. Returns event-side persistence diagnostics for
 * normalized round and standing rows; skipped provider rows are counted in
 * stats but are not written as fake diagnostic entities.
 */
export async function publishLiveScoreUpdate(
  result: LiveScoreResult,
  scope: LiveScoreScope,
  deps: LiveScorePublisherDeps,
): Promise<LiveScorePersistenceResult> {
  // 1. Validate before anything is persisted.
  const parsed = LiveScoreResultSchema.safeParse(result);
  if (!parsed.success) {
    deps.logger?.error(
      {
        action: 'liveScore.publish.validationFailed',
        data: { providerId: deps.providerId, issues: parsed.error.issues },
      },
      'Rejected LiveScoreResult that failed schema validation',
    );
    throw new LiveScoreValidationError('schema mismatch', parsed.error.issues);
  }
  const validated = parsed.data;
  const updatesReturned = countLiveScoreUpdates(validated);

  // 2/3. The event the sync is about (#2182), never one re-found by the provider's id for it: one
  // provider event can reach several competitions' events (#2154). With its league and sport,
  // through its Season, then the per-category persistence path.
  const sportEvent = await deps.prisma.sportEvent.findUnique({
    where: { id: scope.sportEventId },
    select: {
      id: true, status: true, endDate: true,
      slots: { select: { seasonSlot: { select: { definition: { select: { competition: { select: { fieldSource: true } } } } } } } },
      sportLeagueSeason: { select: { sportLeague: { select: { id: true, scoringFamily: true, sport: { select: { sport: true } }, ...SYNC_PROVIDER_SELECT } } } },
    },
  });
  if (!sportEvent) {
    deps.logger?.warn(
      {
        action: 'liveScore.publish.unknownSportEvent',
        data: { providerId: deps.providerId, sportEventId: scope.sportEventId, category: validated.category },
      },
      'Skipping live-score persistence — the event the sync is about is gone',
    );
    // The WARN above is the diagnostic record.
    return {
      updatesReturned,
      updatesPersisted: 0,
      updatesSkipped: updatesReturned,
      writeDiagnostics: emptySyncWriteDiagnostics(),
    };
  }

  // A live score is accepted while its event takes scores (`eventTakesScores`): scheduled, since the
  // feed's first score starts it (#2013); in progress; and completed within its provider's
  // correction window (#2640), where the writers store a correction and raise it on a settled slot.
  // A draft is not released.
  if (!eventTakesScores(scoresWindowOf(sportEvent), deps.now())) {
    deps.logger?.warn(
      {
        action: 'liveScore.publish.eventNotInProgress',
        data: { providerId: deps.providerId, sportEventId: sportEvent.id, status: sportEvent.status },
      },
      'Skipping live-score persistence — the event takes no scores now',
    );
    return {
      updatesReturned,
      updatesPersisted: 0,
      updatesSkipped: updatesReturned,
      writeDiagnostics: emptySyncWriteDiagnostics(),
    };
  }

  // The event's scoring family writes the batch into its own result rows (#606), and only a
  // batch of the one category it accepts: a family entered by an admin accepts none.
  const writer = deps.scoringFamilyForEvent({
    sport: sportEvent.sportLeagueSeason.sportLeague.sport.sport,
    scoringFamily: sportEvent.sportLeagueSeason.sportLeague.scoringFamily,
  }).liveScores;
  const acceptedCategory = writer?.category ?? null;
  // An event never crosses competitions (#2154), so its slots' competitions agree.
  const seatsFed = sportEvent.slots.some(({ seasonSlot }) => seasonSlot.definition.competition.fieldSource === PrismaCompetitionFieldSource.SEATS);
  const target: LiveScoreTargetEvent = { id: sportEvent.id, fieldSource: seatsFed ? CompetitionFieldSource.SEATS : CompetitionFieldSource.FEED };
  const write = writer === null ? null : writeFor(writer, deps, target, validated);
  if (write === null) {
    deps.logger?.warn(
      {
        action: 'liveScore.publish.categoryNotAccepted',
        data: {
          providerId: deps.providerId,
          sportEventId: sportEvent.id,
          sport: sportEvent.sportLeagueSeason.sportLeague.sport.sport,
          category: validated.category,
          acceptedCategory,
        },
      },
      'Skipping live-score persistence — the event\'s scoring family does not accept this live-score category',
    );
    return {
      updatesReturned,
      updatesPersisted: 0,
      updatesSkipped: updatesReturned,
      writeDiagnostics: emptySyncWriteDiagnostics(),
    };
  }
  try {
    const written = await write();
    // The scores are saved: a finding that fails to raise is logged and the write's result stands,
    // so the sync run is not failed or retried for a side record. The next sync raises it again.
    try {
      await deps.findings.raiseUnmappedParticipants({
        sportLeagueId: sportEvent.sportLeagueSeason.sportLeague.id,
        providerSourceId: deps.providerId,
        participants: (written.unmappedExternalIds ?? []).map((externalId) => ({ externalId, name: null })),
      });
      await deps.findings.raiseOfSource(deps.providerId, (written.gameFindings ?? []).map((finding) => ({
        ...finding,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: sportEvent.sportLeagueSeason.sportLeague.id,
        sportEventId: sportEvent.id,
        providerValueName: null,
      })));
      const resolved = written.resolvedGameFindings ?? [];
      for (const kind of new Set(resolved.map((finding) => finding.kind))) {
        await deps.findings.resolveOfEventValuesOfSource(deps.providerId, {
          kind,
          sportLeagueId: sportEvent.sportLeagueSeason.sportLeague.id,
          sportEventId: sportEvent.id,
          providerValues: resolved.filter((finding) => finding.kind === kind).map((finding) => finding.providerValue),
        });
      }
      await deps.findings.raiseOverrideFlags(deps.providerId, {
        sportLeagueId: sportEvent.sportLeagueSeason.sportLeague.id,
        sportEventId: sportEvent.id,
        flags: written.overrideFlags ?? [],
      });
      await deps.findings.resolveOfClosedOverrides(written.closedOverrideIds ?? []);
    } catch (err) {
      deps.logger?.error(
        { action: 'ingestion.syncFinding.raiseFailed', err, sportEventId: sportEvent.id, providerId: deps.providerId },
        'Raising unmapped participant findings failed; the scores were written',
      );
    }
    return written;
  } finally {
    deps.fieldCache?.forget(sportEvent.id);
  }
}

/**
 * The family writer's write of this batch, or null when the writer takes another category. Each
 * pair is narrowed together, so a writer is only ever handed the result it is typed for.
 */
function writeFor(
  writer: LiveScoreWriter,
  deps: LiveScoreWriteDeps,
  event: LiveScoreTargetEvent,
  result: LiveScoreResult,
): (() => Promise<LiveScorePersistenceResult>) | null {
  if (writer.category === 'GOLF' && result.category === 'GOLF') return () => writer.persist(deps, event, result);
  if (writer.category === 'GAME' && result.category === 'GAME') return () => writer.persist(deps, event, result);
  if (writer.category === 'RACE' && result.category === 'RACE') return () => writer.persist(deps, event, result);
  return null;
}

/**
 * The parts of an event `eventTakesScores` reads: its status, and for a completed one its end and
 * its provider's correction window. A completed event with no stored end has no window.
 */
function scoresWindowOf(event: { status: SportEventStatus; endDate: Date | null; sportLeagueSeason: { sportLeague: SyncProviderRow } }) {
  if (event.status !== SportEventStatus.COMPLETED || event.endDate === null) return { status: event.status };
  const syncCorrectionHours = syncCorrectionHoursOf(event.sportLeagueSeason.sportLeague);
  return { status: event.status, endDate: event.endDate, ...(syncCorrectionHours !== null && { syncCorrectionHours }) };
}
