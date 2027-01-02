/**
 * Sync findings (#1999, league model 2): the one list of problems the sync found. The sync raises
 * them here; the root admin's Findings list reads them and resolves, waives, reopens or fixes
 * each. A finding that opens as an ERROR is logged with `ingestion.syncFinding.errorOpened`, which
 * a CloudWatch metric filter counts and alarms on (`infrastructure/terraform/monitoring.tf`).
 */
import type { AdminOverrideFlagRaise } from '../../admin-overrides/decide-auto-write';
import { OverrideFindings } from './override-findings';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../../core/clock';
import type { BackgroundJobRepository, ProviderSettingsRepository, ProviderSyncFindingActionDefinitionReader, ProviderSyncFindingKindDefinitionReader, ProviderSyncFindingLeagueCount, ProviderSyncFindingRepository, ProviderSyncFindingSubjectCounts, SlotNamePatternChoice, ProviderDefinitionMappingRepository, SlotDefinitionReader, SlotStatusRepository } from '@poolmaster/shared/db';
import {
  CodedError, syncMappingsOf,
  ACTION_NEEDED_SYNC_FINDING_SEVERITIES,
  compareByEnumOrder,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingSeverityOrder,
  ProviderSyncFindingStatus,
  ProviderSyncRunStatus,
  providerSyncFindingActions,
  providerSyncFindingSubjectMismatch,
  isResettleFindingKind,
  type BackgroundJobRequest,
  type OverrideFindingKind,
  type ProviderRowRef,
  type ProviderSettings,
  type ProviderSyncFinding,
  type ProviderSyncFindingRaise,
  type ProviderSyncFindingStatusAction,
  type ProviderSyncFindingStatusChange,
  type ProviderSyncKind,
  type ProviderSyncRun,
  type SportLeagueSyncProviders,
  groupFindingsIntoRows,
} from '@poolmaster/shared/domain';
import type { ParticipantService } from '../../participants/service';
import type { JobRequests, OwnRequestJobs } from '../../background-jobs/background-job-queue';
import { rateLeaguePlayersRequest } from '../../player-ratings/rate-league-players-job';
import type { ResolveMappedParticipantFindingsJobPayload } from './mapped-participant-findings-job';
import { DomainEventType, type DomainEvents, type SettledSlotCorrected } from '../../domain-events';
import type { AdminOverrideOffers, FindingKickoffGame, FindingSlotStart } from '../../admin-overrides/admin-override-offers';
import { queuedSlotSettlesOf } from '../../contests/settle-slot-job-requests';

/** A raise whose own-row subject columns do not fit its kind (#2347): a bug in the code raising it. */
class ProviderSyncFindingSubjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderSyncFindingSubjectError';
  }
}

/** A finding as the Findings page reads it: the row, and the actions it offers now (#3349). */
export interface ProviderSyncFindingView {
  finding: ProviderSyncFinding;
  actions: ProviderSyncFindingAction[];
  /** The Game its kickoff entry fills (#3497): set exactly when it offers ENTER_KICKOFF. */
  kickoffGame: FindingKickoffGame | null;
  /** The Season slot its start entry fills (#3498): set exactly when it offers ENTER_SLOT_START. */
  slotStart: FindingSlotStart | null;
  /** When its slot's Re-settle waiting to run is due (#3088): set only on a finding that offers RESETTLE, while one waits. */
  resettleQueuedAt: Date | null;
}

/** The outcomes a sync run ends in: the ones `checkRunOutcome` reads. */
export type SyncRunOutcome = typeof ProviderSyncRunStatus.FAILED | typeof ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS | typeof ProviderSyncRunStatus.COMPLETED;

/** What each way a run ends does to the two findings about a sync's own outcome. */
const FINDINGS_OF_RUN_OUTCOME: { readonly [Outcome in SyncRunOutcome]: { raises: ProviderSyncFindingKind | null; resolves: readonly ProviderSyncFindingKind[] } } = {
  [ProviderSyncRunStatus.FAILED]: { raises: ProviderSyncFindingKind.SYNC_FAILED, resolves: [] },
  [ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]: { raises: ProviderSyncFindingKind.SYNC_ROWS_FAILED, resolves: [ProviderSyncFindingKind.SYNC_FAILED] },
  [ProviderSyncRunStatus.COMPLETED]: { raises: null, resolves: [ProviderSyncFindingKind.SYNC_FAILED, ProviderSyncFindingKind.SYNC_ROWS_FAILED] },
};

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
  repository: Pick<ProviderSyncFindingRepository, 'countOpenNotAboutOverridesByLeague' | 'countOpenOfSeveritiesBySubject' | 'escalateOpenOfLeagueValues' | 'findAll' | 'findById' | 'findOpenLeagueValues' | 'hasOpenOfOverride' | 'openAboutOverrides' | 'raise' | 'resolveOpenMovedSubjects' | 'resolveOpenOfCompetitionWithoutEventExceptValues' | 'resolveOpenOfCup' | 'resolveOpenOfEvent' | 'resolveOpenOfEventAndMatch' | 'resolveOpenOfEventAtProvider' | 'resolveOpenOfEventAtProviderExceptValues' | 'resolveOpenOfEventMatches' | 'resolveOpenOfEventValues' | 'resolveOpenOfLeagueAtProvider' | 'resolveOpenOfLeagueAtProviderNotSeenSince' | 'resolveOpenOfLeagueCompetitionValues' | 'resolveOpenOfLeagueExceptParticipants' | 'resolveOpenOfLeagueExceptValues' | 'resolveOpenOfLeagueSlots' | 'resolveOpenOfLeagueValues' | 'resolveOpenOfLeagueWithoutEventValues' | 'resolveOpenOfLeagues' | 'resolveOpenOfLeaguesAtSyncKind' | 'resolveOpenOfOverrides' | 'resolveOpenOfProviderEventsExceptSlots' | 'resolveOpenOfProviderExceptLeagueSyncKinds' | 'resolveOpenOfProviderExceptSeasons' | 'resolveOpenOfProviderExceptSlots' | 'resolveOpenOfProviderExceptValues' | 'resolveOpenOfProviders' | 'resolveOpenOfSeasonEventsExceptValues' | 'resolveOpenOfSeasonSlotNotSeenSince' | 'resolveOpenOfSeasonSlots' | 'resolveOpenOfSeasonValueExceptSlots' | 'resolveOpenOfSyncRun' | 'setStatus'>;
  /** The Provider rows, read only by the webhook secret check (`checkWebhookSecrets`); every other question takes the row id its caller holds (#3406). */
  providers: Pick<ProviderSettingsRepository, 'findAll'>;
  /** Mapping a participant from a finding goes through the participants' own bind. */
  participants: Pick<ParticipantService, 'findById' | 'bindProviderMapping'>;
  /** A league's slot definitions, asked of the sport catalog, and the names a Provider's tournaments are placed on them by (#2011). */
  slotDefinitions: Pick<SlotDefinitionReader, 'findEventsMappingAt' | 'findNames'>;
  slotNamePatterns: Pick<ProviderDefinitionMappingRepository, 'findSlotNamePatterns' | 'addSlotNamePattern'>;
  /** Builds a Re-run's rating job (#2028), which its route starts (#3152). */
  jobs: JobRequests;
  /** The door for work a person asked for by name (#4529): a failed one is theirs to press again. */
  ownRequestJobs: OwnRequestJobs;
  /** The one raise of a settled slot's results revision (#4553), written with its correction's finding. */
  slotRevisions: Pick<SlotStatusRepository, 'raiseResultsRevision'>;
  /** A correction to a settled slot's follow-ups (#3060), written with its finding. */
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  /** What each finding offers now: a finding about an override only what the override offers (#3349). */
  offers: Pick<AdminOverrideOffers, 'findingOffersOf'>;
  /** What each finding kind is (#4423): asked for a raise, which holds only its kind, and for the kinds a Re-settle corrects. */
  kindDefinitions: ProviderSyncFindingKindDefinitionReader;
  /** What each action is (#4423): the status a status action sets. */
  actionDefinitions: Pick<ProviderSyncFindingActionDefinitionReader, 'definitionOf'>;
  /** The waiting jobs, read for the Re-settle each Re-settle finding's slot has queued (#3088). */
  queuedJobs: Pick<BackgroundJobRepository, 'queuedRunAtOf'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** The findings the sync tick raises on a Game and resolves once the Game no longer holds them (#2013, #3064, #3068). */
export type GameFindingKind = typeof ProviderSyncFindingKind.GAME_OVERDUE | typeof ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE | typeof ProviderSyncFindingKind.GAME_KICKOFF_MISSING
  | typeof ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF;

/** The findings the provider findings check holds on a Season slot it reads (#2383, #3064, #3301). */
export type SlotFindingKind = typeof ProviderSyncFindingKind.SLOT_HAS_NO_GAMES | typeof ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START | typeof ProviderSyncFindingKind.START_TIME_MISSING
  | typeof ProviderSyncFindingKind.SLOT_NOT_SETTLED | typeof ProviderSyncFindingKind.SLOT_NOT_PLAYED;

/** The findings the provider findings check holds on a Season it reads (#2644). */
export type SeasonFindingKind = typeof ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE;

/** The findings the provider findings check holds on a whole sport league it reads (#3303). */
export type LeagueFindingKind = typeof ProviderSyncFindingKind.NEXT_SEASON_MISSING;

/**
 * The one list of sync findings: the sync raises them here and the root admin resolves them here.
 */
/**
 * A settled slot corrected, once per slot, for each raise of a result or stats change after
 * settlement (#3060): a raise of a kind that is such a correction (`isSettledSlotCorrection`).
 */
function settledSlotCorrectionsOf(raises: readonly ProviderSyncFindingRaise[], kindDefinitions: Pick<ProviderSyncFindingKindDefinitionReader, 'definitionOf'>, correctedAt: Date): SettledSlotCorrected[] {
  const bySlot = new Map<string, SettledSlotCorrected>();
  for (const raise of raises) {
    if (!kindDefinitions.definitionOf(raise.kind).isSettledSlotCorrection || !raise.seasonSlotId || !raise.sportEventId || bySlot.has(raise.seasonSlotId)) continue;
    bySlot.set(raise.seasonSlotId, { type: DomainEventType.SETTLED_SLOT_CORRECTED, seasonSlotId: raise.seasonSlotId, sportEventId: raise.sportEventId, correctedAt });
  }
  return [...bySlot.values()];
}

export class ProviderSyncFindingService {
  private readonly overrideFindings: OverrideFindings;

  constructor(private readonly deps: ProviderSyncFindingServiceDeps) {
    this.overrideFindings = new OverrideFindings({ repository: deps.repository, now: deps.now });
  }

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
      const mismatch = providerSyncFindingSubjectMismatch(raise, this.deps.kindDefinitions.definitionOf(raise.kind));
      if (mismatch !== null) throw new ProviderSyncFindingSubjectError(mismatch);
    }
    const now = this.now();
    const corrections = settledSlotCorrectionsOf(raises, this.deps.kindDefinitions, now);
    // A settled slot's results changed (#4553): its revision is raised here, in the unit of work
    // that wrote the corrected value, so a settle that read the old revision leaves the slot due.
    if (corrections.length > 0) await this.deps.slotRevisions.raiseResultsRevision(corrections.map((correction) => correction.seasonSlotId), now);
    const followUps = await this.deps.domainEvents.collectAll(corrections);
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
   * Findings a sync raises against its Provider row, the one the caller already read with the
   * league's mapping (#3406, #3421): each is raised against that row.
   */
  async raiseOfProvider(provider: ProviderRowRef, raises: ReadonlyArray<Omit<ProviderSyncFindingRaise, 'providerId'>>): Promise<void> {
    await this.raiseOfProviderCounted(provider, raises);
  }

  /** `raiseOfProvider`, answering how many findings opened (#2921). */
  async raiseOfProviderCounted(provider: ProviderRowRef, raises: ReadonlyArray<Omit<ProviderSyncFindingRaise, 'providerId'>>): Promise<number> {
    if (raises.length === 0) return 0;
    return this.raiseCounted(raises.map((raise) => ({ ...raise, providerId: provider.id })));
  }

  /**
   * The feed's participant ids that no participant of the league is mapped to: one WARNING per
   * league, Provider and id, whatever event it came up in.
   */
  async raiseUnmappedParticipants(input: {
    sportLeagueId: string;
    provider: ProviderRowRef;
    participants: readonly UnmappedFeedParticipant[];
  }): Promise<void> {
    if (input.participants.length === 0) return;
    await this.raise(input.participants.map((participant) => ({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: input.sportLeagueId,
      sportEventId: null,
      providerId: input.provider.id,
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
    provider: ProviderRowRef;
    found: boolean;
  }): Promise<void> {
    if (input.found) {
      await this.raise([{
        kind: input.kind,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: input.sportLeagueId,
        sportEventId: input.sportEventId,
        providerId: input.provider.id,
        providerValue: null,
        providerValueName: null,
      }]);
      return;
    }
    await this.deps.repository.resolveOpenOfEventAtProvider({
      kind: input.kind,
      sportLeagueId: input.sportLeagueId,
      sportEventId: input.sportEventId,
      provider: input.provider,
    }, this.now());
  }

  /**
   * A sync run's outcome, once recorded (#2092, #4494): an ERROR on its league, event (none for a
   * league's events sync), Provider and sync kind, naming the run. A FAILED run raises SYNC_FAILED;
   * it says nothing of single rows, so an open SYNC_ROWS_FAILED stays. A run that completed with
   * item errors raises SYNC_ROWS_FAILED with how many, and resolves SYNC_FAILED, since the sync ran.
   * A COMPLETED run resolves both. A run with no league of ours checks nothing. The run's outcome is
   * already written, so a findings write that fails is logged, never thrown: it cannot fail a run
   * that succeeded, nor hide why one failed.
   */
  async checkRunOutcome(
    run: Pick<ProviderSyncRun, 'id' | 'kind' | 'providerId' | 'providerCode' | 'sportLeagueId' | 'sportEventId'>,
    outcome: SyncRunOutcome,
    itemErrorCount = 0,
  ): Promise<void> {
    if (run.sportLeagueId === null) return;
    const subject = { sportLeagueId: run.sportLeagueId, sportEventId: run.sportEventId, syncKind: run.kind };
    const { raises, resolves } = FINDINGS_OF_RUN_OUTCOME[outcome];
    try {
      if (raises !== null) {
        await this.raise([{
          ...subject, kind: raises, providerId: run.providerId, severity: ProviderSyncFindingSeverity.ERROR, providerValue: null, providerValueName: null, syncRunId: run.id,
          ...(outcome === ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS && { reason: null, reasonCount: itemErrorCount }),
        }]);
      }
      if (resolves.length > 0) await this.deps.repository.resolveOpenOfSyncRun({ ...subject, kinds: resolves, provider: { id: run.providerId, code: run.providerCode } }, this.now());
    } catch (error) {
      this.deps.logger?.error(
        { action: 'ingestion.syncFinding.checkFailed', data: { syncRunId: run.id, outcome }, err: error },
        'Could not check the sync run\'s outcome for findings',
      );
    }
  }

  /**
   * One event's check, from a sync, of the feed's participants it finds something of (#2223): a
   * WARNING per participant found, named by its feed id and name, and every other open finding of
   * the kind on the event resolves, since the sync no longer finds it.
   */
  async checkEventParticipantsOfProvider(input: {
    kind: ProviderSyncFindingKind;
    sportLeagueId: string;
    sportEventId: string;
    provider: ProviderRowRef;
    found: ReadonlyArray<{ externalId: string; name: string | null }>;
  }): Promise<void> {
    const subject = { kind: input.kind, sportLeagueId: input.sportLeagueId, sportEventId: input.sportEventId };
    await this.deps.repository.resolveOpenOfEventAtProviderExceptValues({ ...subject, provider: input.provider, exceptProviderValues: input.found.map((participant) => participant.externalId) }, this.now());
    await this.raise(input.found.map((participant) => ({
      ...subject,
      providerId: input.provider.id,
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
    syncedLeagues: readonly Pick<SportLeagueSyncProviders, 'id' | 'syncProviders'>[];
    isMissingSecret: (provider: ProviderSettings) => boolean;
  }): Promise<void> {
    const raises: ProviderSyncFindingRaise[] = [];
    const resolves = (await this.deps.providers.findAll()).map((provider) => {
      const row = { id: provider.id, code: provider.code };
      if (!input.isMissingSecret(provider)) return { provider: row };
      // A league any of whose kinds the provider syncs (#3288) waits on its webhooks.
      const syncedIds = input.syncedLeagues.filter((league) => syncMappingsOf(league).some((mapping) => mapping.providerCode === provider.code)).map((league) => league.id);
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
      return { provider: row, exceptSportLeagueIds: syncedIds };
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
    provider: ProviderRowRef;
    leagues: readonly { sportLeagueId: string; severity: ProviderSyncFindingSeverity }[];
  }): Promise<void> {
    if (input.leagues.length === 0) return;
    const opened = await this.deps.repository.raise(input.leagues.map((league) => ({
      kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED,
      severity: league.severity,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerId: input.provider.id,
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
          providerId: input.provider.id,
          providerCode: input.provider.code,
          escalated: !openedLeagues.has(league.sportLeagueId),
        },
        'A sync finding opened as an error',
      );
    }
    this.deps.logger?.warn(
      { action: 'ingestion.syncFinding.providerRateLimited', providerId: input.provider.id, providerCode: input.provider.code, leagues: input.leagues },
      'A provider has rate limited every call for a while',
    );
  }

  /**
   * A competition's check against one Provider's values, with no event (10h.3a, a seed load's group
   * values), still finds these: the competition's other OPEN findings of the kind naming that
   * Provider resolve, in one statement, and another competition's stay open (#3398). Returns how
   * many did.
   */
  async resolveCompetitionValuesExceptOfProvider(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; provider: ProviderRowRef; sportLeagueCompetitionId: string; exceptProviderValues: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfCompetitionWithoutEventExceptValues(
      { kind: input.kind, sportLeagueId: input.sportLeagueId, provider: input.provider, sportLeagueCompetitionId: input.sportLeagueCompetitionId, exceptProviderValues: input.exceptProviderValues },
      this.now(),
    );
  }

  /**
   * The players a provider switch's re-map left for a root admin's "map to" (#2032), among the feed
   * ids given: the provider values of the league's OPEN REMAP_PLAYER_UNMATCHED findings against the
   * Provider. The roster sync makes no player for one of them while it stays open.
   */
  async playersHeldForMapping(input: { sportLeagueId: string; provider: ProviderRowRef; providerValues: readonly string[] }): Promise<Set<string>> {
    return this.deps.repository.findOpenLeagueValues({ ...input, kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED });
  }

  /**
   * An app check on one event no longer finds what it raised (#2015): the event's OPEN findings of
   * the kind resolve, in one statement, whatever Provider they name. Returns how many did.
   */
  async resolveOfEvent(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string }): Promise<number> {
    return this.deps.repository.resolveOpenOfEvent({ kind: input.kind, sportLeagueId: input.sportLeagueId, sportEventId: input.sportEventId }, this.now());
  }

  /**
   * A root admin's entry on one match's Game (#3833): the event's OPEN findings of the kind about the
   * event alone or that match resolve, in one statement; another match's stay. Returns how many did.
   */
  async resolveOfEventAndMatch(input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; sportEventRoundMatchId: string }): Promise<number> {
    return this.deps.repository.resolveOpenOfEventAndMatch(input, this.now());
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
    for (const { code: kind } of this.deps.kindDefinitions.allDefinitions().filter(isResettleFindingKind)) {
      // poolmaster-allow-query-in-loop: the three kinds a Re-settle corrects
      resolved += await this.deps.repository.resolveOpenOfSeasonSlotNotSeenSince({ kind, seasonSlotId, lastSeenBefore }, this.now());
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

  // A league's sync against a Provider (by the row id it read with the league's mapping, #3406) no
  // longer finds what it raised: each question below resolves that league's OPEN findings of the
  // kind about its subject, in one statement, and returns how many did (#2979: one method per
  // question).

  /** Every one the league's sync raised against the Provider, on any event or none. */
  async resolveOfLeagueOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueAtProvider({ ...input, provider }, this.now());
  }

  /** Those last raised before `lastSeenBefore`: a whole-league check that raised again everything it still found (#2537). */
  async resolveOfLeagueOfProviderNotSeenSince(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; lastSeenBefore: Date }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueAtProviderNotSeenSince({ ...input, provider }, this.now());
  }

  /** Those about one of `providerValues`, on any event or none. */
  async resolveValuesOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[] }): Promise<number> {
    return this.resolveValuesOfProviders([provider], input);
  }

  /** Those against any of these providers about one of `providerValues`: the identity action maps the values at every provider that names our keys at once (#3288). */
  async resolveValuesOfProviders(providers: readonly ProviderRowRef[], input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueValues({ ...input, providers }, this.now());
  }

  /** Those against any of these providers about a value within its competition (#3398, #3288). */
  async resolveCompetitionValuesOfProviders(
    providers: readonly ProviderRowRef[],
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; competitionValues: readonly { sportLeagueCompetitionId: string; providerValue: string }[] },
  ): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueCompetitionValues({ ...input, providers }, this.now());
  }

  /** Those about no event and one of `providerValues` (a Season's own findings, a placed conference code). */
  async resolveValuesWithoutEventOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueWithoutEventValues({ ...input, provider }, this.now());
  }

  /** Every one but those about one of `exceptProviderValues`, on any event or none: the subjects the sync still finds. */
  async resolveOfProviderExceptValues(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; exceptProviderValues: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueExceptValues({ ...input, provider }, this.now());
  }

  /** Those naming one of `seasonSlotIds` (#2909): the slots the check now passes. */
  async resolveSlotsOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; seasonSlotIds: readonly string[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfLeagueSlots({ ...input, provider }, this.now());
  }

  /** Those about one provider Season's value but those naming one of `exceptSeasonSlotIds` (#2442): the slate's slots still unnamed. */
  async resolveSeasonValueOfProviderExceptSlots(
    provider: ProviderRowRef,
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValue: string; exceptSeasonSlotIds: readonly string[] },
  ): Promise<number> {
    return this.deps.repository.resolveOpenOfSeasonValueExceptSlots({ ...input, provider }, this.now());
  }

  /** Those about an event of the Season but those about one of `exceptProviderValues` (#2431): the events still unlisted. */
  async resolveSeasonEventsOfProviderExceptValues(
    provider: ProviderRowRef,
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportLeagueSeasonId: string; exceptProviderValues: readonly string[] },
  ): Promise<number> {
    return this.deps.repository.resolveOpenOfSeasonEventsExceptValues({ ...input, provider }, this.now());
  }

  /** The findings about root admin overrides one automatic write met (#3281): `OverrideFindings.raiseOverrideFlags`. */
  raiseOverrideFlags(input: { sportLeagueId: string; sportEventId: string | null; flags: readonly AdminOverrideFlagRaise[] }): Promise<void> {
    return this.overrideFindings.raiseOverrideFlags(input);
  }

  /** These overrides closed, or were kept over the feed: `OverrideFindings.resolveOfClosedOverrides`. */
  resolveOfClosedOverrides(adminOverrideIds: readonly string[]): Promise<number> {
    return this.overrideFindings.resolveOfClosedOverrides(adminOverrideIds);
  }

  /**
   * A root admin's action on an override settled its finding of the kind (#3281): removing or
   * keeping a correction closes its FEED_DISAGREES_WITH_OVERRIDE, acknowledging a replaced fill or
   * putting its value back closes its ADMIN_FILL_REPLACED, each in the admin's name. Answers how
   * many resolved: none when the override had no open finding of the kind.
   */
  async resolveOfOverrideByAdmin(kind: OverrideFindingKind, adminOverrideId: string, userId: string): Promise<number> {
    return this.deps.repository.resolveOpenOfOverrides({ kind, adminOverrideIds: [adminOverrideId], resolvedByUserId: userId }, this.now());
  }

  /** Whether the override has an open finding of the kind (#3281): a replaced fill's actions are offered only while it has. */
  async overrideHasOpenFinding(kind: OverrideFindingKind, adminOverrideId: string): Promise<boolean> {
    return this.deps.repository.hasOpenOfOverride({ kind, adminOverrideId });
  }

  /**
   * An event's OPEN findings of the kind against a Provider (by its row id) about these
   * provider values resolve (#2476): the subjects a sync found fixed. Returns how many did.
   */
  async resolveOfEventValuesOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; providerValues: readonly string[] }): Promise<number> {
    if (input.providerValues.length === 0) return 0;
    return this.deps.repository.resolveOpenOfEventValues({ ...input, provider }, this.now());
  }

  /**
   * An event's OPEN findings of the kind against a Provider (by its row id) about these matches
   * resolve (#3656): the series a score sync counted and found its Games fit. Returns how many did.
   */
  async resolveOfEventMatchesOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; sportEventId: string; sportEventRoundMatchIds: readonly string[] }): Promise<number> {
    if (input.sportEventRoundMatchIds.length === 0) return 0;
    return this.deps.repository.resolveOpenOfEventMatches({ ...input, provider }, this.now());
  }

  /**
   * A league's OPEN findings of the kind against a Provider (by its row id) about one of
   * `subjects`' events and provider values, but naming another participant than that subject
   * does, resolve in one statement (#2388): the subject raised now replaces them. Returns how
   * many did.
   */
  async resolveMovedSubjectsOfProvider(
    provider: ProviderRowRef,
    input: { kind: ProviderSyncFindingKind; sportLeagueId: string; subjects: ReadonlyArray<{ sportEventId: string; providerValue: string; participantId: string | null }> },
  ): Promise<number> {
    if (input.subjects.length === 0) return 0;
    return this.deps.repository.resolveOpenMovedSubjects(
      { kind: input.kind, sportLeagueId: input.sportLeagueId, provider, subjects: input.subjects },
      this.now(),
    );
  }

  /**
   * A league's OPEN findings of the kind against a Provider (by its row id), those with
   * one of `providerValues`, take a new severity (#2355): what was waiting has now been missed.
   * None opens. Returns how many changed.
   */
  async escalateOfProvider(provider: ProviderRowRef, input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[]; severity: ProviderSyncFindingSeverity }): Promise<number> {
    if (input.providerValues.length === 0) return 0;
    return this.deps.repository.escalateOpenOfLeagueValues(
      { kind: input.kind, sportLeagueId: input.sportLeagueId, provider, providerValues: input.providerValues },
      input.severity,
      this.now(),
    );
  }

  /**
   * The sync tick found the Provider's (by its row id) Games with these provider
   * game ids still holding a Game finding of `kind` (#2013): overdue, or postponed with no new date.
   * Every other OPEN finding of that kind of the Provider resolves, in one statement, since its Game
   * no longer holds it. Returns how many did.
   */
  async resolveGameFindingsNoLongerHeld(
    kind: GameFindingKind,
    provider: ProviderRowRef,
    heldGameIds: readonly string[],
  ): Promise<number> {
    return this.deps.repository.resolveOpenOfProviderExceptValues({ kind, provider, exceptProviderValues: heldGameIds }, this.now());
  }

  /**
   * The findings check found these of the Provider's (by its row id) covered Season
   * slots still holding a slot finding of `kind` (#2383, #3064): past their end with no Game,
   * started with no Game placed, or due with no posted start. Every other OPEN finding of that kind
   * of the Provider resolves, in one statement, since its slot no longer holds it. Returns how many did.
   */
  async resolveSlotFindingsNoLongerHeld(kind: SlotFindingKind, provider: ProviderRowRef, heldSeasonSlotIds: readonly string[]): Promise<number> {
    return this.deps.repository.resolveOpenOfProviderExceptSlots({ kind, provider, exceptSeasonSlotIds: heldSeasonSlotIds }, this.now());
  }

  /**
   * The findings check read these of the Provider's (by its row id) completed events, still within
   * their correction window, and found these events and Season slots still holding
   * EVENT_ROUND_NOT_SCORED (#3523). Every other OPEN finding of the kind about an event it read
   * resolves, in one statement; one about an event it did not read (past its window) stays open
   * until a round write resolves it. Returns how many did.
   */
  async resolveEventRoundsNotScoredNoLongerHeld(provider: ProviderRowRef, read: { sportEventIds: readonly string[]; held: readonly { sportEventId: string; seasonSlotId: string }[] }): Promise<number> {
    return this.deps.repository.resolveOpenOfProviderEventsExceptSlots({ kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED, provider, sportEventIds: read.sportEventIds, except: read.held }, this.now());
  }

  /**
   * The findings check found these Seasons of the Provider's leagues (by its row id) still holding
   * the kind (#2644). Every other OPEN finding of the kind of the Provider resolves, in one
   * statement. Returns how many did.
   */
  async resolveSeasonFindingsNoLongerHeld(kind: SeasonFindingKind, provider: ProviderRowRef, heldSportLeagueSeasonIds: readonly string[]): Promise<number> {
    return this.deps.repository.resolveOpenOfProviderExceptSeasons({ kind, provider, exceptSportLeagueSeasonIds: heldSportLeagueSeasonIds }, this.now());
  }

  /**
   * The findings check found these of the Provider's (by its row id) sport leagues
   * still holding a league finding of `kind` (#3303). Every other OPEN finding of that kind of the
   * Provider resolves, in one statement, since its league no longer holds it. Returns how many did.
   */
  async resolveLeagueFindingsNoLongerHeld(kind: LeagueFindingKind, provider: ProviderRowRef, heldSportLeagueIds: readonly string[]): Promise<number> {
    return this.deps.repository.resolveOpenOfProviders({ kind, providers: [{ provider, exceptSportLeagueIds: heldSportLeagueIds }] }, this.now());
  }

  /**
   * The findings check found these leagues and sync kinds of the Provider (by its row
   * id) still overdue for a load (#3282). Every other OPEN PROVIDER_LOAD_OVERDUE finding of the
   * Provider resolves, in one statement. Returns how many did.
   */
  async resolveLoadOverdueNoLongerHeld(provider: ProviderRowRef, held: readonly { sportLeagueId: string; syncKind: ProviderSyncKind }[]): Promise<number> {
    return this.deps.repository.resolveOpenOfProviderExceptLeagueSyncKinds({ kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider, except: held }, this.now());
  }

  /**
   * A document of `syncKind` was loaded for these leagues from the Provider (#3282): their OPEN
   * PROVIDER_LOAD_OVERDUE findings about the kind resolve, in the load's unit of work. Returns how
   * many did.
   */
  async resolveLoadOverdueOfLoad(provider: ProviderRowRef, load: { sportLeagueIds: readonly string[]; syncKind: ProviderSyncKind }): Promise<number> {
    if (load.sportLeagueIds.length === 0) return 0;
    return this.deps.repository.resolveOpenOfLeaguesAtSyncKind({ kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE, provider, ...load }, this.now());
  }

  /** The Provider answered again: its rate-limit findings resolve. Returns how many did. */
  async resolveProviderRateLimited(provider: ProviderRowRef): Promise<number> {
    return this.deps.repository.resolveOpenOfProviders({ kind: ProviderSyncFindingKind.PROVIDER_RATE_LIMITED, providers: [{ provider }] }, this.now());
  }

  /**
   * Feed ids were mapped to participants (#2069), by any path: their OPEN unmapped participant
   * findings in the league resolve, in one statement. Returns how many did.
   */
  async resolveMappedParticipants(payload: ResolveMappedParticipantFindingsJobPayload): Promise<number> {
    const resolved = await this.deps.repository.resolveOpenOfLeagueValues({
      kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT,
      sportLeagueId: payload.sportLeagueId,
      providers: [payload.provider],
      providerValues: payload.externalIds,
    }, this.now());
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.mappedParticipantsResolved', sportLeagueId: payload.sportLeagueId, providerId: payload.provider.id, providerCode: payload.provider.code, mapped: payload.externalIds.length, resolved },
      'Resolved the unmapped participant findings of newly mapped feed ids',
    );
    return resolved;
  }

  /**
   * How many Findings rows of sync findings need a root admin's action now (#3308, #3303): the
   * OPEN findings of the severities `providerSyncFindingNeedsAction` marks, per sport league and in
   * all, the findings about the overrides of one row counted once, by the grouping the Findings
   * list makes its rows with (`groupFindingsIntoRows`, #3284 slices 7+8). The Findings menu's count
   * is the total and the Sports page's Issues each league's entry, from these reads, so the two
   * always agree. One grouped count and one read of the open findings about overrides.
   */
  async countNeedingAction(): Promise<FindingsNeedingAction> {
    const [notAboutOverrides, aboutOverrides] = await Promise.all([
      this.deps.repository.countOpenNotAboutOverridesByLeague(ACTION_NEEDED_SYNC_FINDING_SEVERITIES),
      this.deps.repository.openAboutOverrides(ACTION_NEEDED_SYNC_FINDING_SEVERITIES),
    ]);
    // A row's findings are all about one row of one league, so its first names the league it counts in.
    const byLeague = new Map(notAboutOverrides.map((league) => [league.sportLeagueId, league.count]));
    for (const row of groupFindingsIntoRows(aboutOverrides)) {
      const [first] = row.findings;
      byLeague.set(first.sportLeagueId, (byLeague.get(first.sportLeagueId) ?? 0) + 1);
    }
    const sportLeagues = [...byLeague].map(([sportLeagueId, count]) => ({ sportLeagueId, count })).sort((left, right) => left.sportLeagueId.localeCompare(right.sportLeagueId));
    return { total: sportLeagues.reduce((total, league) => total + league.count, 0), sportLeagues };
  }

  /**
   * How many of one sport league's findings that need a root admin's action now name each Season
   * slot and each event (#3409): the rule of `countNeedingAction`, grouped by subject, for the
   * league's Season list. One grouped count.
   */
  async countNeedingActionBySubject(sportLeagueId: string): Promise<ProviderSyncFindingSubjectCounts> {
    return this.deps.repository.countOpenOfSeveritiesBySubject(sportLeagueId, ACTION_NEEDED_SYNC_FINDING_SEVERITIES);
  }

  /**
   * Every finding kept, most serious first by the severity's declared order (#3308), then most
   * recently seen first. Nothing pages it (the nightly cleanup deletes resolved ones, `kept.resolvedFindingsDays`), so it is sorted
   * here, by the one order the domain holds, rather than by the database enum's.
   */
  async list(): Promise<ProviderSyncFindingView[]> {
    const findings = await this.deps.repository.findAll();
    const bySeverity = compareByEnumOrder(ProviderSyncFindingSeverityOrder);
    // Array sort is stable, so findings of one severity keep the repository's most-recently-seen order.
    return this.viewsOf([...findings].sort((left, right) => bySeverity(left.severity, right.severity)));
  }

  /** One finding, as the Findings list has it. 404 SYNC_FINDING_NOT_FOUND. */
  async get(findingId: string): Promise<ProviderSyncFindingView> {
    return this.viewOf(await this.require(findingId));
  }

  /**
   * Each finding with the actions it offers now (#3349), in a fixed number of reads however many:
   * a finding about an override offers only what the override's own read offers, and a start
   * finding its kickoff entry only while its Game can be filled (#3497).
   */
  async viewsOf(findings: readonly ProviderSyncFinding[]): Promise<ProviderSyncFindingView[]> {
    const offers = await this.deps.offers.findingOffersOf(findings);
    const actionsOf = (finding: ProviderSyncFinding) => offers.get(finding.id)?.actions ?? [];
    // A Re-settle finding says when its slot's waiting Re-settle is due (#3088): one read for the page.
    const resettleSlotOf = (finding: ProviderSyncFinding) => (actionsOf(finding).includes(ProviderSyncFindingAction.RESETTLE) ? finding.seasonSlot?.id ?? null : null);
    const queued = await queuedSlotSettlesOf(this.deps.queuedJobs, findings.flatMap((finding) => resettleSlotOf(finding) ?? []));
    return findings.map((finding) => {
      const slotId = resettleSlotOf(finding);
      return {
        finding,
        actions: actionsOf(finding),
        kickoffGame: offers.get(finding.id)?.kickoffGame ?? null,
        slotStart: offers.get(finding.id)?.slotStart ?? null,
        resettleQueuedAt: slotId === null ? null : queued.get(slotId) ?? null,
      };
    });
  }

  private async viewOf(finding: ProviderSyncFinding): Promise<ProviderSyncFindingView> {
    const [view] = await this.viewsOf([finding]);
    return view ?? { finding, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null };
  }

  private async require(findingId: string): Promise<ProviderSyncFinding> {
    const finding = await this.deps.repository.findById(findingId);
    if (finding === null) throw notFound(findingId);
    return finding;
  }

  /**
   * A root admin resolving, waiving or reopening a finding, from the status they saw (#3022). 404
   * SYNC_FINDING_NOT_FOUND; 409 SYNC_FINDING_STATUS_CHANGED when the finding no longer holds the
   * status they saw, as when the sync resolved it after their read, or
   * SYNC_FINDING_ACTION_NOT_OFFERED when it does not offer the action now; 422
   * SYNC_FINDING_WAIVE_NOTE_REQUIRED for a waive with no note.
   */
  async changeStatus(findingId: string, input: { action: ProviderSyncFindingStatusAction; seenStatus: ProviderSyncFindingStatus; waiveNote: string | null; userId: string }): Promise<ProviderSyncFindingView> {
    const finding = await this.require(findingId);
    if (finding.status !== input.seenStatus) throw statusChanged(finding);
    this.assertOffered(finding, input.action);
    const status = this.deps.actionDefinitions.definitionOf(input.action).setsStatus;
    const waiveNote = input.waiveNote?.trim() ?? '';
    if (status === ProviderSyncFindingStatus.WAIVED && waiveNote === '') {
      throw new CodedError('SYNC_FINDING_WAIVE_NOTE_REQUIRED', 'Say why the finding is waived.', { field: 'waiveNote' });
    }
    const saved = await this.setStatusFrom(finding, {
      status,
      waiveNote: status === ProviderSyncFindingStatus.WAIVED ? waiveNote : null,
      changedByUserId: input.userId,
      changedAt: this.now(),
    });
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.statusChanged', findingId, kind: saved.kind, status, userId: input.userId },
      'A root admin changed a sync finding\'s status',
    );
    return this.viewOf(saved);
  }

  /**
   * An unmapped participant's fix: maps the feed's id to a participant of the finding's league,
   * through the participants' own bind, and resolves the finding. 404 SYNC_FINDING_NOT_FOUND or
   * PARTICIPANT_NOT_FOUND; 409 SYNC_FINDING_ACTION_NOT_OFFERED; 422
   * SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE for a participant of another league.
   */
  async mapParticipant(findingId: string, input: { participantId: string; userId: string }): Promise<ProviderSyncFindingView> {
    const finding = await this.require(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.MAP_PARTICIPANT);
    const participant = await this.deps.participants.findById(input.participantId);
    if (participant === null) {
      throw new CodedError('PARTICIPANT_NOT_FOUND', `Participant ${input.participantId} was not found.`);
    }
    if (participant.sportLeagueId !== finding.sportLeague.id) {
      throw new CodedError('SYNC_FINDING_PARTICIPANT_OTHER_LEAGUE', `${participant.name} is not in ${finding.sportLeague.name}.`);
    }
    const source = this.mappingSourceOf(finding);
    await this.deps.participants.bindProviderMapping(participant.id, source.providerId, source.externalId);
    const saved = await this.setStatusFrom(finding, {
      status: ProviderSyncFindingStatus.RESOLVED,
      waiveNote: null,
      changedByUserId: input.userId,
      changedAt: this.now(),
    });
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.participantMapped', findingId, participantId: participant.id, userId: input.userId },
      'A root admin mapped a sync finding\'s feed participant',
    );
    return this.viewOf(saved);
  }

  /**
   * The slot definitions an OPEN SLOT_NAME_UNMATCHED finding's tournament can be linked to (#2011):
   * those its league matches tournaments to by name through its mapping to the finding's Provider,
   * each with the names that already place tournaments on it. 404 SYNC_FINDING_NOT_FOUND; 409
   * SYNC_FINDING_ACTION_NOT_OFFERED.
   */
  async slotLinkChoices(findingId: string): Promise<SlotNamePatternChoice[]> {
    const finding = await this.require(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.LINK_SLOT);
    return (await this.patternChoicesOf(finding))?.slots ?? [];
  }

  /**
   * An OPEN PLAYER_RATING_HISTORY_MISSING finding's Re-run (#2028): the finding, and its league's
   * rating job, one waiting at a time, for its route to start (#3152). The finding stays OPEN; the
   * run resolves it once it finds the history. 404 SYNC_FINDING_NOT_FOUND; 409
   * SYNC_FINDING_ACTION_NOT_OFFERED.
   */
  async rerunRatingsJob(findingId: string, input: { userId: string }): Promise<{ finding: ProviderSyncFindingView; job: BackgroundJobRequest }> {
    const finding = await this.require(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.RERUN_RATINGS);
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.ratingsRerun', findingId, sportLeagueId: finding.sportLeague.id, userId: input.userId },
      'A root admin re-ran a sport league\'s player ratings from a sync finding',
    );
    return { finding: await this.viewOf(finding), job: rateLeaguePlayersRequest(this.deps.ownRequestJobs, finding.sportLeague.id) };
  }

  /**
   * "Link to existing" on an OPEN SLOT_NAME_UNMATCHED finding (#2011): adds the tournament's
   * normalized name as a NAME_PATTERN mapping of the chosen slot definition and resolves the
   * finding, so the next events sync links the tournament there. 404 SYNC_FINDING_NOT_FOUND or
   * SLOT_DEFINITION_NOT_FOUND (not one of the definitions offered); 409
   * SYNC_FINDING_ACTION_NOT_OFFERED, or SLOT_NAME_PATTERN_TAKEN when the name already places a
   * tournament.
   */
  async linkSlot(findingId: string, input: { slotDefinitionId: string; userId: string }): Promise<ProviderSyncFindingView> {
    const finding = await this.require(findingId);
    this.assertOffered(finding, ProviderSyncFindingAction.LINK_SLOT);
    const choices = await this.patternChoicesOf(finding);
    if (choices === null || !choices.slots.some((slot) => slot.slotDefinitionId === input.slotDefinitionId)) {
      throw new CodedError('SLOT_DEFINITION_NOT_FOUND', `Slot ${input.slotDefinitionId} is not one ${finding.sportLeague.name} matches tournaments to by name.`);
    }
    const pattern = this.mappingSourceOf(finding).externalId;
    const added = await this.deps.slotNamePatterns.addSlotNamePattern({
      sportLeagueId: finding.sportLeague.id,
      sportLeagueProviderMappingId: choices.sportLeagueProviderMappingId,
      slotDefinitionId: input.slotDefinitionId,
      pattern,
    });
    if (added === 'TAKEN') {
      throw new CodedError('SLOT_NAME_PATTERN_TAKEN', `"${pattern}" already places a tournament on a slot of ${finding.sportLeague.name}.`);
    }
    const saved = await this.setStatusFrom(finding, {
      status: ProviderSyncFindingStatus.RESOLVED,
      waiveNote: null,
      changedByUserId: input.userId,
      changedAt: this.now(),
    });
    this.deps.logger?.info(
      { action: 'ingestion.syncFinding.slotLinked', findingId, slotDefinitionId: input.slotDefinitionId, pattern, userId: input.userId },
      'A root admin linked a sync finding\'s tournament name to a slot',
    );
    return this.viewOf(saved);
  }

  /** The league's NAME_PATTERN definitions through its mapping to the finding's Provider; null without one. */
  private async patternChoicesOf(finding: ProviderSyncFinding): Promise<{ sportLeagueProviderMappingId: string; slots: SlotNamePatternChoice[] } | null> {
    if (finding.provider === null) return null;
    const sportLeagueProviderMappingId = await this.deps.slotDefinitions.findEventsMappingAt(finding.sportLeague.id, finding.provider.id);
    if (sportLeagueProviderMappingId === null) return null;
    const patternsOf = new Map<string, string[]>();
    for (const { slotDefinitionId, pattern } of await this.deps.slotNamePatterns.findSlotNamePatterns(sportLeagueProviderMappingId)) {
      patternsOf.set(slotDefinitionId, [...(patternsOf.get(slotDefinitionId) ?? []), pattern]);
    }
    const definitions = await this.deps.slotDefinitions.findNames([...patternsOf.keys()]);
    return { sportLeagueProviderMappingId, slots: definitions.map((definition) => ({ ...definition, patterns: patternsOf.get(definition.slotDefinitionId) ?? [] })) };
  }

  /**
   * Writes a root admin's status change from the status the service read (#3022): a finding the
   * sync moved since then is left as the sync left it, and the admin is told to reload.
   */
  private async setStatusFrom(finding: ProviderSyncFinding, change: Omit<ProviderSyncFindingStatusChange, 'from'>): Promise<ProviderSyncFinding> {
    const saved = await this.deps.repository.setStatus(finding.id, { ...change, from: finding.status });
    if (saved !== null) return saved;
    const now = await this.require(finding.id);
    throw statusChanged(now);
  }

  private assertOffered(finding: ProviderSyncFinding, action: ProviderSyncFindingAction): void {
    if (!providerSyncFindingActions(finding).includes(action)) {
      throw new CodedError('SYNC_FINDING_ACTION_NOT_OFFERED', `A ${finding.status} ${finding.kind} finding does not offer ${action}.`);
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

}

function statusChanged(finding: ProviderSyncFinding): CodedError {
  return new CodedError('SYNC_FINDING_STATUS_CHANGED', `Sync finding ${finding.id} is ${finding.status} now; reload it to see what changed.`);
}

function notFound(findingId: string): CodedError {
  return new CodedError('SYNC_FINDING_NOT_FOUND', `Sync finding ${findingId} was not found.`);
}
