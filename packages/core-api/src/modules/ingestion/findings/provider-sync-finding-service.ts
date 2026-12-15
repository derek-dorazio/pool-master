/**
 * Sync findings (#1999, league model 2): the one list of problems the sync found. The sync raises
 * them here; the root admin's Findings list reads them and resolves, waives, reopens or fixes
 * each. A finding that opens as an ERROR is logged with `ingestion.syncFinding.errorOpened`, which
 * a CloudWatch metric filter counts and alarms on (`infrastructure/terraform/monitoring.tf`).
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import type { ProviderSyncFindingLeagueCount, ProviderSyncFindingRepository, SlotNamePatternChoice, SlotNamePatternChoices, SlotNamePatternRepository } from '@poolmaster/shared/db';
import {
  ACTION_NEEDED_SYNC_FINDING_SEVERITIES,
  compareByEnumOrder,
  PROVIDER_SYNC_FINDING_STATUS_ACTIONS,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingSeverityOrder,
  ProviderSyncFindingStatus,
  ProviderSyncRunStatus,
  providerCodeOfSourceId,
  providerSyncFindingActions,
  providerSyncFindingSubjectMismatch,
  RESETTLE_FINDING_KINDS,
  type ProviderSettings,
  type ProviderSyncFinding,
  type ProviderSyncFindingRaise,
  type ProviderSyncFindingStatusAction,
  type ProviderSyncRun,
  type SportLeague,
} from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import type { ParticipantService } from '../../participants/service';
import { providerByCode } from '../provider-settings-store';
import type { BackgroundJobQueue } from '../../background-jobs/background-job-queue';
import { rateLeaguePlayersRequest } from '../../player-ratings/rate-league-players-job';
import type { ResolveMappedParticipantFindingsJobPayload } from './mapped-participant-findings-job';
import { DomainEventType, type DomainEvents, type SettledSlotCorrected } from '../../domain-events';

class ProviderSyncFindingError extends Error {
  constructor(message: string, readonly code: ApiErrorCode, readonly statusCode: number) {
    super(message);
    this.name = 'ProviderSyncFindingError';
  }
}

/** A raise whose own-row subject columns do not fit its kind (#2347): a bug in the code raising it. */
class ProviderSyncFindingSubjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderSyncFindingSubjectError';
  }
}

/** The outcomes a sync run ends in: the ones `checkRunOutcome` reads. */
export type SyncRunOutcome = typeof ProviderSyncRunStatus.FAILED | typeof ProviderSyncRunStatus.COMPLETED;

/** A participant id the feed sent that no participant of the league is mapped to. */
export interface UnmappedFeedParticipant {
  externalId: string;
  /** The feed's name for them, when it sent one. */
  name: string | null;
}

/** The findings that need an action (#3303): in all, and each sport league's that has any. */
export interface FindingsNeedingAction {
  total: number;
  sportLeagues: ProviderSyncFindingLeagueCount[];
}

export interface ProviderSyncFindingServiceDeps {
  repository: ProviderSyncFindingRepository;
  /** The Provider rows, in memory (ProviderSettingsStore). */
  providers: { all(): readonly ProviderSettings[] };
  /** Mapping a participant from a finding goes through the participants' own bind. */
  participants: Pick<ParticipantService, 'findById' | 'bindProviderMapping'>;
  /** "Link to existing" reads and adds a league's NAME_PATTERN mappings (#2011). */
  slotNamePatterns: SlotNamePatternRepository;
  /** Re-run ratings queues the league's rating job (#2028). */
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  /** A correction to a settled slot's follow-ups (#3060), written with its finding. */
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** The findings the sync tick raises on a Game and resolves once the Game no longer holds them (#2013, #3064, #3068). */
export type GameFindingKind = typeof ProviderSyncFindingKind.GAME_OVERDUE | typeof ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE | typeof ProviderSyncFindingKind.GAME_KICKOFF_MISSING
  | typeof ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF;

/** The findings the provider findings check holds on a Season slot it reads (#2383, #3064, #3301). */
export type SlotFindingKind = typeof ProviderSyncFindingKind.SLOT_HAS_NO_GAMES | typeof ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START | typeof ProviderSyncFindingKind.START_TIME_MISSING
  | typeof ProviderSyncFindingKind.SLOT_NOT_SETTLED;

/** The findings the provider findings check holds on a whole sport league it reads (#3303). */
export type LeagueFindingKind = typeof ProviderSyncFindingKind.NEXT_SEASON_MISSING;

/**
 * The one list of sync findings: the sync raises them here and the root admin resolves them here.
 */
/**
 * The waive note on a synced Game's PERIOD_SCORES_DISAGREE finding a root admin's period entry
 * waives (#2476): a waive needs a note, and this one is the system's, stored like any admin's note.
 */
const PERIODS_HELD_BY_ROOT_ADMIN = 'Periods entered by a root admin: the scores sync leaves them while this finding stays waived.';

/** The note on a Game's GAME_KICKOFF_MISSING a root admin's kickoff waives (#3066): the system's, stored like an admin's. */
const KICKOFF_ENTERED_BY_ROOT_ADMIN = 'Kickoff entered by a root admin: the sync keeps it while the feed sends none, and the feed\'s own kickoff replaces it.';

/** The findings that say a settled slot's result or stats changed: each raise is a new change (#3060). */
const SETTLED_SLOT_CORRECTION_KINDS: ReadonlySet<ProviderSyncFindingKind> = new Set([
  ProviderSyncFindingKind.RESULT_CHANGED_AFTER_SETTLEMENT,
  ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
]);

/**
 * A settled slot corrected, once per slot, for each raise of a result or stats change after
 * settlement (#3060). SLOT_CHANGED_AFTER_COMPLETED is not one: it is raised again on every sync
 * while a completed slot's games no longer complete it, and the slot's correction, once its games
 * are decided, comes as a changed result.
 */
function settledSlotCorrectionsOf(raises: readonly ProviderSyncFindingRaise[], correctedAt: Date): SettledSlotCorrected[] {
  const bySlot = new Map<string, SettledSlotCorrected>();
  for (const raise of raises) {
    if (!SETTLED_SLOT_CORRECTION_KINDS.has(raise.kind) || !raise.seasonSlotId || !raise.sportEventId || bySlot.has(raise.seasonSlotId)) continue;
    bySlot.set(raise.seasonSlotId, { type: DomainEventType.SETTLED_SLOT_CORRECTED, seasonSlotId: raise.seasonSlotId, sportEventId: raise.sportEventId, correctedAt });
  }
  return [...bySlot.values()];
}

export class ProviderSyncFindingService {
  constructor(private readonly deps: ProviderSyncFindingServiceDeps) {}

  private now(): Date {
    return this.deps.now();
  }

  /**
   * Raises the sync's findings, deduplicated per kind and subject; an ERROR that opens is logged
   * for the alarm. A raise whose own-row subject does not fit its kind (#2347) is a bug in the
   * raising code, and none of the batch is written.
   */
  async raise(raises: readonly ProviderSyncFindingRaise[]): Promise<void> {
    await this.raiseCounted(raises);
  }

  /** `raise`, answering how many findings opened: a raise whose finding is open already opens none. */
  async raiseCounted(raises: readonly ProviderSyncFindingRaise[]): Promise<number> {
    if (raises.length === 0) return 0;
    for (const raise of raises) {
      const mismatch = providerSyncFindingSubjectMismatch(raise);
      if (mismatch !== null) throw new ProviderSyncFindingSubjectError(mismatch);
    }
    const now = this.now();
    const followUps = await this.deps.domainEvents.collectAll(settledSlotCorrectionsOf(raises, now));
    const opened = await this.deps.repository.raise(raises, now, followUps.jobs);
    followUps.queued();
    for (const finding of opened) {
      if (finding.severity === ProviderSyncFindingSeverity.ERROR) {
        this.deps.logger?.error(
          { action: 'ingestion.syncFinding.errorOpened', findingId: finding.id, kind: finding.kind, sportLeagueId: finding.sportLeagueId },
          'A sync finding opened as an error',
        );
      }
    }
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.raised', raised: raises.length, opened: opened.length },
      'Raised sync findings',
    );
    return opened.length;
  }

  /**
   * Findings a sync raises knowing its provider by its source id (the feed's `providerId`, as a
   * league's selected provider mapping carries it): each is raised against that Provider's row. A
   * feed with no Provider row (the QA mock feed, until #2039) raises none, and says so.
   */
  async raiseOfSource(providerSourceId: string, raises: ReadonlyArray<Omit<ProviderSyncFindingRaise, 'providerId'>>): Promise<void> {
    await this.raiseOfSourceCounted(providerSourceId, raises);
  }

  /** `raiseOfSource`, answering how many findings opened (#2921). */
  async raiseOfSourceCounted(providerSourceId: string, raises: ReadonlyArray<Omit<ProviderSyncFindingRaise, 'providerId'>>): Promise<number> {
    if (raises.length === 0) return 0;
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) {
      this.deps.logger?.warn(
        { action: 'ingestion.syncFinding.withoutProvider', providerId: providerSourceId, kinds: [...new Set(raises.map((raise) => raise.kind))], count: raises.length },
        'A sync found something to raise, but its feed has no Provider row to raise it for',
      );
      return 0;
    }
    return this.raiseCounted(raises.map((raise) => ({ ...raise, providerId: provider.id })));
  }

  /**
   * The feed's participant ids that no participant of the league is mapped to: one WARNING per
   * league, Provider and id, whatever event it came up in. A feed with no Provider row (the QA
   * mock feed, until #2039) raises none, since there is nothing to map it from.
   */
  async raiseUnmappedParticipants(input: {
    sportLeagueId: string;
    providerSourceId: string;
    participants: readonly UnmappedFeedParticipant[];
  }): Promise<void> {
    if (input.participants.length === 0) return;
    const provider = this.providerOfSourceId(input.providerSourceId);
    if (provider === undefined) {
      this.deps.logger?.warn(
        { action: 'ingestion.syncFinding.unmappedWithoutProvider', providerId: input.providerSourceId, sportLeagueId: input.sportLeagueId, count: input.participants.length },
        'Feed participants are unmapped, but their feed has no Provider row to raise a finding for',
      );
      return;
    }
    await this.raise(input.participants.map((participant) => ({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: input.sportLeagueId,
      sportEventId: null,
      providerId: provider.id,
      providerValue: participant.externalId,
      providerValueName: participant.name,
    })));
  }

  /**
   * One event's check from a sync (#1999): a WARNING on the event when `found`, else its open
   * finding of the kind resolves, since the sync that would raise it no longer does.
   */
  async checkEvent(input: {
    kind: ProviderSyncFindingKind;
    sportLeagueId: string;
    sportEventId: string;
    /** The Provider row (`providers.id`). */
    providerId: string;
    found: boolean;
  }): Promise<void> {
    if (input.found) {
      await this.raise([{
        kind: input.kind,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: input.sportLeagueId,
        sportEventId: input.sportEventId,
        providerId: input.providerId,
        providerValue: null,
        providerValueName: null,
      }]);
      return;
    }
    await this.deps.repository.resolveOpenOfEventAtProvider({
      kind: input.kind,
      sportLeagueId: input.sportLeagueId,
      sportEventId: input.sportEventId,
      providerId: input.providerId,
    }, this.now());
  }

  /**
   * A sync run's outcome, once recorded (#2092): a FAILED run raises SYNC_FAILED, an ERROR on its
   * league, event (none for a league's events sync), Provider and sync kind, naming the run; a
   * COMPLETED run resolves that finding. A run with no league of ours checks nothing. The run's
   * outcome is already written, so a findings write that fails is logged, never thrown: it cannot
   * fail a run that succeeded, nor hide why one failed.
   */
  async checkRunOutcome(
    run: Pick<ProviderSyncRun, 'id' | 'kind' | 'providerId' | 'sportLeagueId' | 'sportEventId'>,
    outcome: SyncRunOutcome,
  ): Promise<void> {
    if (run.sportLeagueId === null) return;
    const subject = {
      kind: ProviderSyncFindingKind.SYNC_FAILED,
      sportLeagueId: run.sportLeagueId,
      sportEventId: run.sportEventId,
      providerId: run.providerId,
      syncKind: run.kind,
    };
    try {
      if (outcome === ProviderSyncRunStatus.FAILED) {
        await this.raise([{ ...subject, severity: ProviderSyncFindingSeverity.ERROR, providerValue: null, providerValueName: null, syncRunId: run.id }]);
        return;
      }
      await this.deps.repository.resolveOpenOfSyncRun(subject, this.now());
    } catch (error) {
      this.deps.logger?.error(
        { action: 'ingestion.syncFinding.checkFailed', data: { syncRunId: run.id, kind: ProviderSyncFindingKind.SYNC_FAILED, outcome }, err: error },
        'Could not check the sync run\'s outcome for findings',
      );
    }
  }

  /**
   * `checkEvent` for a check that knows its provider by its source id (the feed's `providerId`).
   * A feed with no Provider row (the QA mock feed, until #2039) checks nothing.
   */
  async checkEventOfSource(input: Omit<Parameters<ProviderSyncFindingService['checkEvent']>[0], 'providerId'> & { providerSourceId: string }): Promise<void> {
    const { providerSourceId, ...check } = input;
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return;
    await this.checkEvent({ ...check, providerId: provider.id });
  }

  /**
   * One event's check, from a sync, of the feed's participants it finds something of (#2223): a
   * WARNING per participant found, named by its feed id and name, and every other open finding of
   * the kind on the event resolves, since the sync no longer finds it. A feed with no Provider row
   * (the QA mock feed, until #2039) checks nothing.
   */
  async checkEventParticipantsOfSource(input: {
    kind: ProviderSyncFindingKind;
    sportLeagueId: string;
    sportEventId: string;
    providerSourceId: string;
    found: ReadonlyArray<{ externalId: string; name: string | null }>;
  }): Promise<void> {
    const provider = this.providerOfSourceId(input.providerSourceId);
    if (provider === undefined) return;
    const subject = { kind: input.kind, sportLeagueId: input.sportLeagueId, sportEventId: input.sportEventId, providerId: provider.id };
    await this.deps.repository.resolveOpenOfEventAtProviderExceptValues({ ...subject, exceptProviderValues: input.found.map((participant) => participant.externalId) }, this.now());
    await this.raise(input.found.map((participant) => ({
      ...subject,
      severity: ProviderSyncFindingSeverity.WARNING,
      providerValue: participant.externalId,
      providerValueName: participant.name,
    })));
  }

  /**
   * A Provider whose webhooks are switched on while its signing secret is not set: an ERROR on
   * each league it syncs. Once its secret is set, or its webhooks are off, its findings resolve;
   * while it is still missing, a league the Provider no longer syncs has its finding resolved
   * (#2070). Checked when a worker task starts, since the secret is read from its environment.
   * One statement for every Provider, whatever the number of Providers and leagues (#3150).
   */
  async checkWebhookSecrets(input: {
    syncedLeagues: readonly Pick<SportLeague, 'id' | 'selectedProviderMapping'>[];
    isMissingSecret: (provider: ProviderSettings) => boolean;
  }): Promise<void> {
    const raises: ProviderSyncFindingRaise[] = [];
    const resolves = this.deps.providers.all().map((provider) => {
      if (!input.isMissingSecret(provider)) return { providerId: provider.id };
      const syncedIds = input.syncedLeagues.filter((league) => league.selectedProviderMapping?.providerCode === provider.code).map((league) => league.id);
      for (const sportLeagueId of syncedIds) {
        raises.push({
          kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING,
          severity: ProviderSyncFindingSeverity.ERROR,
          sportLeagueId,
          sportEventId: null,
          providerId: provider.id,
          providerValue: null,
          providerValueName: null,
        });
      }
      return { providerId: provider.id, exceptSportLeagueIds: syncedIds };
    });
    await this.deps.repository.resolveOpenOfProviders({ kind: ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING, providers: resolves }, this.now());
    await this.raise(raises);
  }

  /**
   * A Provider that keeps rate limiting (league model 1c): one finding per league it syncs, at the
   * severity the streak has reached there. The rate-limit watch raises only on a change, so each
   * ERROR here, newly open or escalated from a WARNING, is logged once for the alarm.
   */
  async raiseProviderRateLimited(input: {
    providerId: string;
    leagues: readonly { sportLeagueId: string; severity: ProviderSyncFindingSeverity }[];
  }): Promise<void> {
    if (input.leagues.length === 0) return;
    const opened = await this.deps.repository.raise(input.leagues.map((league) => ({
      kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED,
      severity: league.severity,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: input.providerId,
      providerValue: null,
      providerValueName: null,
    })), this.now(), []);
    const openedLeagues = new Set(opened.map((finding) => finding.sportLeagueId));
    for (const league of input.leagues) {
      if (league.severity !== ProviderSyncFindingSeverity.ERROR) continue;
      this.deps.logger?.error(
        {
          action: 'ingestion.syncFinding.errorOpened',
          kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED,
          sportLeagueId: league.sportLeagueId,
          providerId: input.providerId,
          escalated: !openedLeagues.has(league.sportLeagueId),
        },
        'A sync finding opened as an error',
      );
    }
    this.deps.logger?.warn(
      { action: 'ingestion.syncFinding.providerRateLimited', providerId: input.providerId, leagues: input.leagues },
      'A provider has rate limited every call for a while',
    );
  }

  /**
   * A league's check against one Provider's values, with no event (10h.3a, a seed load's group
   * values), still finds these: the league's other OPEN findings of the kind naming that Provider
   * resolve, in one statement. Returns how many did.
   */
  async resolveLeagueValuesOfProvider(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerId: string; exceptProviderValues: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueWithoutEventExceptValues({ kind: input.kind, sportLeagueId: input.sportLeagueId, providerId: input.providerId, exceptProviderValues: input.exceptProviderValues }, this.now());
  }

  /**
   * The players a provider switch's re-map left for a root admin's "map to" (#2032), among the feed
   * ids given: the provider values of the league's OPEN REMAP_PLAYER_UNMATCHED findings against the
   * Provider. The roster sync makes no player for one of them while it stays open.
   */
  async playersHeldForMapping(input: { sportLeagueId: string; providerId: string; providerValues: readonly string[] }): Promise<Set<string>> {
    return this.deps.repository.findOpenLeagueValues({ ...input, kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED });
  }

  /**
   * A whole-league check that raises everything it still finds each run (#2032, a provider re-map):
   * the league's OPEN findings of the kind naming the Provider, on any event or none, that the run
   * did not raise again, in one statement. Returns how many resolved.
   */
  async resolveLeagueKindOfProviderNotSeenSince(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerId: string; runStartedAt: Date }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueAtProvider({ kind: input.kind, sportLeagueId: input.sportLeagueId, providerId: input.providerId, lastSeenBefore: input.runStartedAt }, this.now());
  }

  /**
   * An app check on one event no longer finds what it raised (#2015): the event's OPEN findings of
   * the kind resolve, in one statement, whatever Provider they name. Returns how many did.
   */
  async resolveOfEvent(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string }): Promise<number> {
    return this.deps.repository.resolveOpenOfEvent({ kind: input.kind, sportLeagueId: input.sportLeagueId, sportEventId: input.sportEventId }, this.now());
  }

  /**
   * An app check on one Season slot no longer finds what it raised (#2158): the slot's OPEN
   * findings of the kind resolve, in one statement. Returns how many did.
   */
  async resolveOfSeasonSlot(input: { kind: ProviderSyncFindingKind; seasonSlotId: string }): Promise<number> {
    return this.deps.repository.resolveOpenOfSeasonSlots({ kind: input.kind, seasonSlotIds: [input.seasonSlotId] }, this.now());
  }

  /**
   * Checks on several Season slots no longer find what they raised (#2670): the slots' OPEN
   * findings of the kind resolve, in one statement. Returns how many did.
   */
  async resolveOfSeasonSlots(input: { kind: ProviderSyncFindingKind; seasonSlotIds: readonly string[] }): Promise<number> {
    if (input.seasonSlotIds.length === 0) return 0;
    return this.deps.repository.resolveOpenOfSeasonSlots({ kind: input.kind, seasonSlotIds: input.seasonSlotIds }, this.now());
  }

  /**
   * A cup crowned (#2036): its OPEN findings of the kind no longer hold, in one statement. Returns
   * how many resolved.
   */
  async resolveOfCup(input: { kind: ProviderSyncFindingKind; cupId: string }): Promise<number> {
    return this.deps.repository.resolveOpenOfCup({ kind: input.kind, cupId: input.cupId }, this.now());
  }

  /**
   * A root admin's Re-settle of a Season slot finished (18.B): every OPEN finding naming the slot
   * that a Re-settle corrects, last seen before the Re-settle was asked for, resolves, one
   * statement per kind. One raised again while it ran stays open for the next Re-settle. Returns
   * how many resolved.
   */
  async resolveResettledSlot(seasonSlotId: string, lastSeenBefore: Date): Promise<number> {
    let resolved = 0;
    for (const kind of RESETTLE_FINDING_KINDS) {
      // poolmaster-allow-query-in-loop: the three kinds a Re-settle corrects
      resolved += await this.deps.repository.resolveOpenOfSeasonSlots({ kind, seasonSlotIds: [seasonSlotId], lastSeenBefore }, this.now());
    }
    return resolved;
  }

  /**
   * Checks on several sport leagues no longer find what they raised (#2922): those leagues' OPEN
   * findings of the kind resolve, in one statement. Returns how many did.
   */
  async resolveOfLeagues(input: { kind: ProviderSyncFindingKind; sportLeagueIds: readonly string[] }): Promise<number> {
    if (input.sportLeagueIds.length === 0) return 0;
    return this.deps.repository.resolveOpenOfLeagues({ kind: input.kind, sportLeagueIds: input.sportLeagueIds }, this.now());
  }

  /**
   * An app check on a league no longer finds what it raised (#2028): the league's OPEN findings of
   * the kind resolve, but those about one of `exceptParticipantIds` (#2347), in one statement.
   * Returns how many did.
   */
  async resolveOfLeague(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; exceptParticipantIds: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueExceptParticipants({ kind: input.kind, sportLeagueId: input.sportLeagueId, exceptParticipantIds: input.exceptParticipantIds }, this.now());
  }

  // A league's sync against a Provider (named by its source id) no longer finds what it raised:
  // each question below resolves that league's OPEN findings of the kind about its subject, in one
  // statement, and returns how many did (#2979: one method per question). A feed with no Provider
  // row (the QA mock feed) resolves none.

  /** Every one the league's sync raised against the Provider, on any event or none. */
  async resolveOfLeagueOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfLeagueAtProvider({ ...input, providerId: provider.id }, this.now());
  }

  /** Those last raised before `lastSeenBefore`: a whole-league check that raised again everything it still found (#2537). */
  async resolveOfLeagueOfSourceNotSeenSince(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; lastSeenBefore: Date }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfLeagueAtProvider({ ...input, providerId: provider.id }, this.now());
  }

  /** Those about one of `providerValues`, on any event or none. */
  async resolveValuesOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[] }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfLeagueValues({ ...input, providerId: provider.id }, this.now());
  }

  /** Those about no event and one of `providerValues` (a Season's own findings, a placed conference code). */
  async resolveValuesWithoutEventOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[] }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfLeagueWithoutEventValues({ ...input, providerId: provider.id }, this.now());
  }

  /** Every one but those about one of `exceptProviderValues`, on any event or none: the subjects the sync still finds. */
  async resolveOfSourceExceptValues(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; exceptProviderValues: readonly string[] }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfLeagueExceptValues({ ...input, providerId: provider.id }, this.now());
  }

  /** Those naming one of `seasonSlotIds` (#2909): the slots the check now passes. */
  async resolveSlotsOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; seasonSlotIds: readonly string[] }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfLeagueSlots({ ...input, providerId: provider.id }, this.now());
  }

  /** Those about one provider Season's value but those naming one of `exceptSeasonSlotIds` (#2442): the slate's slots still unnamed. */
  async resolveSeasonValueOfSourceExceptSlots(
    providerSourceId: string,
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValue: string; exceptSeasonSlotIds: readonly string[] },
  ): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfSeasonValueExceptSlots({ ...input, providerId: provider.id }, this.now());
  }

  /** Those about an event of the Season but those about one of `exceptProviderValues` (#2431): the events still unlisted. */
  async resolveSeasonEventsOfSourceExceptValues(
    providerSourceId: string,
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportLeagueSeasonId: string; exceptProviderValues: readonly string[] },
  ): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfSeasonEventsExceptValues({ ...input, providerId: provider.id }, this.now());
  }

  /**
   * The provider values of an event's WAIVED findings of the kind against a Provider (named by its
   * source id), among those given (#2476): none for a source with no Provider row.
   */
  async waivedValuesOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportEventId: string; providerValues: readonly string[] }): Promise<Set<string>> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return new Set();
    return this.deps.repository.findWaivedValues({ ...input, providerId: provider.id });
  }

  /**
   * A root admin takes a synced Game's periods over from the feed (#2476): its PERIOD_SCORES_DISAGREE
   * finding at each Provider that maps the Game is raised and waived in their name, with a note
   * saying so, and the scores sync leaves the Game's periods as the admin enters them while it stays
   * waived (`waivedValuesOfSource`). The one-off remediation domain-model-concepts §4 *Not in the model* allows; reopening or resolving
   * the finding hands the periods back to the feed. Two statements, and none for no mapping.
   */
  async holdGamePeriodsForRootAdmin(input: {
    sportLeagueId: string;
    sportEventId: string;
    mappings: readonly { providerId: string; externalId: string }[];
    userId: string;
  }): Promise<void> {
    if (input.mappings.length === 0) return;
    const now = this.now();
    const kind = ProviderSyncFindingKind.PERIOD_SCORES_DISAGREE;
    await this.deps.repository.raise(input.mappings.map(({ providerId, externalId }) => ({
      kind,
      severity: ProviderSyncFindingSeverity.INFO,
      sportLeagueId: input.sportLeagueId,
      sportEventId: input.sportEventId,
      providerId,
      providerValue: externalId,
      providerValueName: null,
    })), now, []);
    await this.deps.repository.waiveOpenOfEventValues(
      { kind, sportEventId: input.sportEventId, providerValues: input.mappings.map((mapping) => mapping.externalId) },
      { waiveNote: PERIODS_HELD_BY_ROOT_ADMIN, changedByUserId: input.userId, changedAt: now },
    );
    this.deps.logger?.info({ action: 'ingestion.syncFinding.periodsHeldByRootAdmin', sportEventId: input.sportEventId, userId: input.userId }, 'A root admin took a synced Game\'s periods over from the feed');
  }

  /**
   * A root admin enters a synced Game's kickoff the feed has not sent (#3066, option A): its
   * GAME_KICKOFF_MISSING at each Provider that maps the Game is raised and waived in their name, with
   * a note saying so. While it stays waived the kickoff is the admin's (`enteredKickoffValuesOfSource`):
   * the sync keeps it while the feed sends none, and the feed's first kickoff with its time replaces
   * it and resolves the finding (`releaseEnteredKickoffsOfSource`). The one-off remediation
   * domain-model-concepts §4 *Not in the model* allows. Two statements, and none for no mapping.
   */
  async holdGameKickoffForRootAdmin(input: {
    sportLeagueId: string;
    sportEventId: string;
    mappings: readonly { providerId: string; externalId: string }[];
    userId: string;
  }): Promise<void> {
    if (input.mappings.length === 0) return;
    const now = this.now();
    const kind = ProviderSyncFindingKind.GAME_KICKOFF_MISSING;
    await this.deps.repository.raise(input.mappings.map(({ providerId, externalId }) => ({
      kind,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: input.sportLeagueId,
      sportEventId: input.sportEventId,
      providerId,
      providerValue: externalId,
      providerValueName: null,
    })), now, []);
    await this.deps.repository.waiveOpenOfEventValues(
      { kind, sportEventId: input.sportEventId, providerValues: input.mappings.map((mapping) => mapping.externalId) },
      { waiveNote: KICKOFF_ENTERED_BY_ROOT_ADMIN, changedByUserId: input.userId, changedAt: now },
    );
    this.deps.logger?.info({ action: 'ingestion.syncFinding.kickoffEnteredByRootAdmin', sportEventId: input.sportEventId, userId: input.userId }, 'A root admin entered a synced Game\'s kickoff the feed has not sent');
  }

  /**
   * Which of these Games, by their ids at a Provider (named by its source id), have a kickoff a root
   * admin entered (#3066): the one answer to "was this kickoff entered", a waived GAME_KICKOFF_MISSING.
   */
  async enteredKickoffValuesOfSource(providerSourceId: string, input: { sportEventId: string; providerValues: readonly string[] }): Promise<Set<string>> {
    return this.waivedValuesOfSource(providerSourceId, { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, ...input });
  }

  /**
   * Which of these Games have a kickoff a root admin entered (#3066), each by the Provider rows that
   * map it: the one answer for a Game, a waived GAME_KICKOFF_MISSING at any of them. Answers the
   * Games' ids. One statement however many Games, none for no mapped Game.
   */
  async enteredKickoffsOf(games: readonly { id: string; sportEventId: string; mappings: readonly { providerId: string; externalId: string }[] }[]): Promise<Set<string>> {
    const held = await this.deps.repository.findWaivedSubjects({
      kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING,
      subjects: games.flatMap((game) => game.mappings.map(({ providerId, externalId }) => ({ sportEventId: game.sportEventId, providerId, providerValue: externalId }))),
    });
    return new Set(games
      .filter((game) => game.mappings.some((mapping) => held.some((subject) => subject.sportEventId === game.sportEventId && subject.providerId === mapping.providerId && subject.providerValue === mapping.externalId)))
      .map((game) => game.id));
  }

  /**
   * The feed's own kickoff replaced these Games' entered kickoffs (#3066): their waived
   * GAME_KICKOFF_MISSING resolves. Returns how many did; none for a source with no Provider row.
   */
  async releaseEnteredKickoffsOfSource(providerSourceId: string, input: { sportEventId: string; providerValues: readonly string[] }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveWaivedOfEventValues({ kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, providerId: provider.id, ...input }, this.now());
  }

  /**
   * An event's OPEN findings of the kind against a Provider (named by its source id) about these
   * provider values resolve (#2476): the subjects a sync found fixed. Returns how many did.
   */
  async resolveOfEventValuesOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; providerValues: readonly string[] }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined || input.providerValues.length === 0) return 0;
    return this.deps.repository.resolveOpenOfEventValues({ ...input, providerId: provider.id }, this.now());
  }

  /**
   * A league's OPEN findings of the kind against a Provider (named by its source id) about one of
   * `subjects`' events and provider values, but naming another participant than that subject
   * does, resolve in one statement (#2388): the subject raised now replaces them. Returns how
   * many did.
   */
  async resolveMovedSubjectsOfSource(
    providerSourceId: string,
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; subjects: ReadonlyArray<{ sportEventId: string; providerValue: string; participantId: string | null }> },
  ): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined || input.subjects.length === 0) return 0;
    return this.deps.repository.resolveOpenMovedSubjects(
      { kind: input.kind, sportLeagueId: input.sportLeagueId, providerId: provider.id, subjects: input.subjects },
      this.now(),
    );
  }

  /**
   * A league's OPEN findings of the kind against a Provider (named by its source id), those with
   * one of `providerValues`, take a new severity (#2355): what was waiting has now been missed.
   * None opens. Returns how many changed.
   */
  async escalateOfSource(providerSourceId: string, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[]; severity: ProviderSyncFindingSeverity }): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined || input.providerValues.length === 0) return 0;
    return this.deps.repository.escalateOpenOfLeagueValues(
      { kind: input.kind, sportLeagueId: input.sportLeagueId, providerId: provider.id, providerValues: input.providerValues },
      input.severity,
      this.now(),
    );
  }

  /**
   * The sync tick found the Provider's (by its adapter's source id) Games with these provider
   * game ids still holding a Game finding of `kind` (#2013): overdue, or postponed with no new date.
   * Every other OPEN finding of that kind of the Provider resolves, in one statement, since its Game
   * no longer holds it. Returns how many did.
   */
  async resolveGameFindingsNoLongerHeld(
    kind: GameFindingKind,
    providerSourceId: string,
    heldGameIds: readonly string[],
  ): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfProviderExceptValues({ kind, providerId: provider.id, exceptProviderValues: heldGameIds }, this.now());
  }

  /**
   * The findings check found these of the Provider's (by its adapter's source id) covered Season
   * slots still holding a slot finding of `kind` (#2383, #3064): past their end with no Game,
   * started with no Game placed, or due with no posted start. Every other OPEN finding of that kind
   * of the Provider resolves, in one statement, since its slot no longer holds it. Returns how many did.
   */
  async resolveSlotFindingsNoLongerHeld(kind: SlotFindingKind, providerSourceId: string, heldSeasonSlotIds: readonly string[]): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfProviderExceptSlots({ kind, providerId: provider.id, exceptSeasonSlotIds: heldSeasonSlotIds }, this.now());
  }

  /**
   * The findings check found these of the Provider's (by its adapter's source id) sport leagues
   * still holding a league finding of `kind` (#3303). Every other OPEN finding of that kind of the
   * Provider resolves, in one statement, since its league no longer holds it. Returns how many did.
   */
  async resolveLeagueFindingsNoLongerHeld(kind: LeagueFindingKind, providerSourceId: string, heldSportLeagueIds: readonly string[]): Promise<number> {
    const provider = this.providerOfSourceId(providerSourceId);
    if (provider === undefined) return 0;
    return this.deps.repository.resolveOpenOfProviders({ kind, providers: [{ providerId: provider.id, exceptSportLeagueIds: heldSportLeagueIds }] }, this.now());
  }

  /** The Provider answered again: its rate-limit findings resolve. Returns how many did. */
  async resolveProviderRateLimited(providerId: string): Promise<number> {
    return this.deps.repository.resolveOpenOfProviders({ kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, providers: [{ providerId }] }, this.now());
  }

  /**
   * Feed ids were mapped to participants (#2069), by any path: their OPEN unmapped participant
   * findings in the league resolve, in one statement. Returns how many did.
   */
  async resolveMappedParticipants(payload: ResolveMappedParticipantFindingsJobPayload): Promise<number> {
    const resolved = await this.deps.repository.resolveOpenOfLeagueValues({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      sportLeagueId: payload.sportLeagueId,
      providerId: payload.providerId,
      providerValues: payload.externalIds,
    }, this.now());
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.mappedParticipantsResolved', sportLeagueId: payload.sportLeagueId, providerId: payload.providerId, mapped: payload.externalIds.length, resolved },
      'Resolved the unmapped participant findings of newly mapped feed ids',
    );
    return resolved;
  }

  /**
   * How many findings need a root admin's action now (#3308, #3303): the OPEN ones of the
   * severities `providerSyncFindingNeedsAction` marks, per sport league and in all. The Findings
   * menu's count is the total and the Sports page's Issues each league's entry, from this one read,
   * so the two always agree. One grouped count.
   */
  async countNeedingAction(): Promise<FindingsNeedingAction> {
    const sportLeagues = await this.deps.repository.countOpenOfSeveritiesByLeague(ACTION_NEEDED_SYNC_FINDING_SEVERITIES);
    return { total: sportLeagues.reduce((total, league) => total + league.count, 0), sportLeagues };
  }

  /**
   * Every finding kept, most serious first by the severity's declared order (#3308), then most
   * recently seen first. Nothing pages it (resolved ones are cleared after 90 days), so it is sorted
   * here, by the one order the domain holds, rather than by the database enum's.
   */
  async list(): Promise<ProviderSyncFinding[]> {
    const findings = await this.deps.repository.findAll();
    const bySeverity = compareByEnumOrder(ProviderSyncFindingSeverityOrder);
    // Array sort is stable, so findings of one severity keep the repository's most-recently-seen order.
    return [...findings].sort((left, right) => bySeverity(left.severity, right.severity));
  }

  async get(findingId: string): Promise<ProviderSyncFinding> {
    const finding = await this.deps.repository.findById(findingId);
    if (finding === null) throw notFound(findingId);
    return finding;
  }

  /**
   * A root admin resolving, waiving or reopening a finding. 404 SYNC_FINDING_NOT_FOUND; 409
   * SYNC_FINDING_ACTION_NOT_OFFERED when the finding does not offer the action now; 422
   * SYNC_FINDING_WAIVE_NOTE_REQUIRED for a waive with no note.
   */
  async changeStatus(findingId: string, input: { action: ProviderSyncFindingStatusAction; waiveNote: string | null; userId: string }): Promise<ProviderSyncFinding> {
    const finding = await this.get(findingId);
    this.assertOffered(finding, input.action);
    const status = PROVIDER_SYNC_FINDING_STATUS_ACTIONS[input.action];
    const waiveNote = input.waiveNote?.trim() ?? '';
    if (status === ProviderSyncFindingStatus.WAIVED && waiveNote === '') {
      throw new ProviderSyncFindingError('Say why the finding is waived.', 'SYNC_FINDING_WAIVE_NOTE_REQUIRED', 422);
    }
    const saved = await this.deps.repository.setStatus(findingId, {
      status,
      waiveNote: status === ProviderSyncFindingStatus.WAIVED ? waiveNote : null,
      changedByUserId: input.userId,
      changedAt: this.now(),
    });
    if (saved === null) throw notFound(findingId);
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.statusChanged', findingId, kind: saved.kind, status, userId: input.userId },
      'A root admin changed a sync finding\'s status',
    );
    return saved;
  }

  /**
   * An unmapped participant's fix: maps the feed's id to a participant of the finding's league,
   * through the participants' own bind, and resolves the finding. 404 SYNC_FINDING_NOT_FOUND or
   * PARTICIPANT_NOT_FOUND; 409 SYNC_FINDING_ACTION_NOT_OFFERED; 422
   * SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE for a participant of another league.
   */
  async mapParticipant(findingId: string, input: { participantId: string; userId: string }): Promise<ProviderSyncFinding> {
    const finding = await this.get(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.MAP_PARTICIPANT);
    const participant = await this.deps.participants.findById(input.participantId);
    if (participant === null) {
      throw new ProviderSyncFindingError(`Participant ${input.participantId} was not found.`, 'PARTICIPANT_NOT_FOUND', 404);
    }
    if (participant.sportLeagueId !== finding.sportLeague.id) {
      throw new ProviderSyncFindingError(`${participant.name} is not in ${finding.sportLeague.name}.`, 'SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE', 422);
    }
    const source = this.mappingSourceOf(finding);
    await this.deps.participants.bindProviderMapping(participant.id, source.providerId, source.externalId);
    const saved = await this.deps.repository.setStatus(findingId, {
      status: ProviderSyncFindingStatus.RESOLVED,
      waiveNote: null,
      changedByUserId: input.userId,
      changedAt: this.now(),
    });
    if (saved === null) throw notFound(findingId);
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.participantMapped', findingId, participantId: participant.id, userId: input.userId },
      'A root admin mapped a sync finding\'s feed participant',
    );
    return saved;
  }

  /**
   * The slot definitions an OPEN SLOT_NAME_UNMATCHED finding's tournament can be linked to (#2011):
   * those its league matches tournaments to by name through its mapping to the finding's Provider,
   * each with the names that already place tournaments on it. 404 SYNC_FINDING_NOT_FOUND; 409
   * SYNC_FINDING_ACTION_NOT_OFFERED.
   */
  async slotLinkChoices(findingId: string): Promise<SlotNamePatternChoice[]> {
    const finding = await this.get(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.LINK_SLOT);
    return (await this.patternChoicesOf(finding))?.slots ?? [];
  }

  /**
   * "Link to existing" on an OPEN SLOT_NAME_UNMATCHED finding (#2011): adds the tournament's
   * normalized name as a NAME_PATTERN mapping of the chosen slot definition and resolves the
   * finding, so the next events sync links the tournament there. 404 SYNC_FINDING_NOT_FOUND or
   * SLOT_DEFINITION_NOT_FOUND (not one of the definitions offered); 409
   * SYNC_FINDING_ACTION_NOT_OFFERED, or SLOT_NAME_PATTERN_TAKEN when the name already places a
   * tournament.
   */
  /**
   * An OPEN PLAYER_RATING_HISTORY_MISSING finding's Re-run (#2028): queues its league's rating job,
   * one waiting at a time. The finding stays OPEN; the run resolves it once it finds the history.
   * 404 SYNC_FINDING_NOT_FOUND; 409 SYNC_FINDING_ACTION_NOT_OFFERED.
   */
  async rerunRatings(findingId: string, input: { userId: string }): Promise<ProviderSyncFinding> {
    const finding = await this.get(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.RERUN_RATINGS);
    // poolmaster-allow-direct-job: a root admin's Re-run starts the league's rating
    await this.deps.jobs.enqueueAll([rateLeaguePlayersRequest(this.deps.jobs, finding.sportLeague.id)]);
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.ratingsRerun', findingId, sportLeagueId: finding.sportLeague.id, userId: input.userId },
      'A root admin re-ran a sport league\'s player ratings from a sync finding',
    );
    return finding;
  }

  async linkSlot(findingId: string, input: { slotDefinitionId: string; userId: string }): Promise<ProviderSyncFinding> {
    const finding = await this.get(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.LINK_SLOT);
    const choices = await this.patternChoicesOf(finding);
    if (choices === null || !choices.slots.some((slot) => slot.slotDefinitionId === input.slotDefinitionId)) {
      throw new ProviderSyncFindingError(`Slot ${input.slotDefinitionId} is not one ${finding.sportLeague.name} matches tournaments to by name.`, 'SLOT_DEFINITION_NOT_FOUND', 404);
    }
    const pattern = this.mappingSourceOf(finding).externalId;
    const added = await this.deps.slotNamePatterns.addPattern({
      sportLeagueId: finding.sportLeague.id,
      sportLeagueProviderMappingId: choices.sportLeagueProviderMappingId,
      slotDefinitionId: input.slotDefinitionId,
      pattern,
    });
    if (added === 'TAKEN') {
      throw new ProviderSyncFindingError(`"${pattern}" already places a tournament on a slot of ${finding.sportLeague.name}.`, 'SLOT_NAME_PATTERN_TAKEN', 409);
    }
    const saved = await this.deps.repository.setStatus(findingId, {
      status: ProviderSyncFindingStatus.RESOLVED,
      waiveNote: null,
      changedByUserId: input.userId,
      changedAt: this.now(),
    });
    if (saved === null) throw notFound(findingId);
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.slotLinked', findingId, slotDefinitionId: input.slotDefinitionId, pattern, userId: input.userId },
      'A root admin linked a sync finding\'s tournament name to a slot',
    );
    return saved;
  }

  /** The league's NAME_PATTERN definitions through its mapping to the finding's Provider; null without one. */
  private async patternChoicesOf(finding: ProviderSyncFinding): Promise<SlotNamePatternChoices | null> {
    return finding.provider === null ? null : this.deps.slotNamePatterns.findChoices(finding.sportLeague.id, finding.provider.id);
  }

  private assertOffered(finding: ProviderSyncFinding, action: ProviderSyncFindingAction): void {
    if (!providerSyncFindingActions(finding).includes(action)) {
      throw new ProviderSyncFindingError(
        `A ${finding.status} ${finding.kind} finding does not offer ${action}.`,
        'SYNC_FINDING_ACTION_NOT_OFFERED',
        409,
      );
    }
  }

  /**
   * The Provider row a mapping names (#2040), and the value the feed sent. An UNMAPPED_PARTICIPANT
   * or SLOT_NAME_UNMATCHED finding always has both.
   */
  private mappingSourceOf(finding: ProviderSyncFinding): { providerId: string; externalId: string } {
    if (finding.provider === null || finding.providerValue === null) {
      throw new Error(`Finding ${finding.id} names no Provider row or feed value to map from`);
    }
    return { providerId: finding.provider.id, externalId: finding.providerValue };
  }

  private providerOfSourceId(providerSourceId: string): ProviderSettings | undefined {
    const code = providerCodeOfSourceId(providerSourceId);
    return code === undefined ? undefined : providerByCode(this.deps.providers.all(), code);
  }
}

function notFound(findingId: string): ProviderSyncFindingError {
  return new ProviderSyncFindingError(`Sync finding ${findingId} was not found.`, 'SYNC_FINDING_NOT_FOUND', 404);
}
