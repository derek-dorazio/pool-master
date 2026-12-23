/**
 * The root admin's League page (#1865): one sport league's syncs, events and participants. The
 * reader gathers each read's facts in a fixed number of grouped queries; everything here is
 * computed from them, with the Sports page's overview rules for health and issues.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type {
  SportEventPageFacts,
  SportEventPlayerFieldRow,
  SportEventRepository,
  SportLeagueEventFacts,
  SportLeaguePageEvent,
  SportLeaguePageLeague,
  SportLeaguePageReader,
  SportLeaguePageRun,
} from '@poolmaster/shared/db';
import {
  SportEventParticipantStatus,
  AutoReleaseCheckOutcome,
  autoReleaseWindowOpensAt,
  nextSlotToStart,
  nextSlotStart,
  fieldOrderDecision,
  orderSportLeagueSeasons,
  orderSportLeagueStructure,
  ParticipantAddedBy,
  ProviderSyncKind,
  syncMappingsOf,
  syncProviderOf,
  ProviderSyncRunStatus,
  SportEventReleaseAtKind,
  SportEventReleaseMode,
  SportEventStatus,
  SportLeagueSyncAction,
  SportLeagueSyncMode,
  type SportEventOverview,
  type SportLeagueEventOverview,
  type SportLeagueParticipantOverview,
  type SportLeagueSeasonList,
  type SportLeagueConference,
  type SportLeaguePosition,
  type SportLeagueStructure,
  type SportLeagueSync,
  type SportLeagueSyncProvider,
  type SportLeagueSyncs,
  type Sport,
  type UpcomingSportEvent,
} from '@poolmaster/shared/domain';
import { documentCoversOneEvent } from '@poolmaster/shared/dto';
import { failedRunItemsOf, issuesOf, syncHealthOf, syncKindsRun, syncOffReasonOf } from './sport-league-overview';
import type { ProviderWebhookSwitch } from '../ingestion/provider-webhook-switch';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { ProviderDocumentScopes } from '../ingestion/provider-document-scope';


export interface SportLeaguePageServiceDeps {
  reader: SportLeaguePageReader;
  /**
   * Whether a provider's webhooks drive its live scores, with a poll only while an event is in
   * play (#1499): its row, read with the league, switched on with its webhooks, and its secret set here.
   */
  webhooks: Pick<ProviderWebhookSwitch, 'isOn'>;
  /** The clock a draft's planned release is judged by (its next slot to start, #2049). */
  now: Clock;
  /** The document downloads a row whose sync takes loaded documents offers (#3283). */
  documentDownloads: Pick<ProviderDocumentScopes, 'downloadsOf'>;
  /** Each covering event's contest count, from the event owner (#3409). */
  sportEvents: Pick<SportEventRepository, 'countContests'>;
  /** Each slot's and event's findings needing action, by the Findings count's rule (#3409). */
  findings: Pick<ProviderSyncFindingService, 'countNeedingActionBySubject'>;
  /** Where a covering event deleted between the Season list's reads is noted (#3409). */
  logger: Pick<FastifyBaseLogger, 'warn'>;
}

export class SportLeaguePageService {
  constructor(private readonly deps: SportLeaguePageServiceDeps) {}

  private now(): Date {
    return this.deps.now();
  }

  /** Null when the league does not exist. */
  async listSyncs(sportLeagueId: string): Promise<SportLeagueSyncs | null> {
    const facts = await this.deps.reader.readSyncFacts(sportLeagueId);
    if (facts === null) return null;
    // A league's row names the league's current Season, so only a kind whose documents cover a Season.
    const documentDownloads = await this.deps.documentDownloads.downloadsOf({
      sportLeagueId,
      sportEventId: null,
      kinds: loadedDocumentKinds(facts.league).filter((kind) => !documentCoversOneEvent(kind)),
    });
    return {
      // The Syncs dialog saves through the provider league the events sync reads (#3288 b moves it onto each row).
      provider: syncProviderOf(facts.league, ProviderSyncKind.EVENTS)?.syncProvider ?? null,
      offersIdentityMappings: syncMappingsOf(facts.league).some((mapping) => mapping.syncProvider.namesOurKeys),
      syncs: buildSportLeagueSyncs(facts.league, facts.latestRuns, { scoresByWebhook: this.scoresByWebhook(facts.league), syncsRoster: facts.syncsRoster, readsBoxScores: facts.readsBoxScores, documentDownloads, rowsOf: SyncRowsOf.LEAGUE }),
    };
  }

  /**
   * The sport's events coming up but not yet open for contest set-up (#3458), soonest first: each
   * draft of a switched-on league with a dated slot still to start, at that slot's start, with
   * when set-up opens where its league releases it on its own. Empty when there is none.
   */
  async listUpcomingEvents(sport: Sport): Promise<UpcomingSportEvent[]> {
    const now = this.now();
    const upcoming = (await this.deps.reader.readUpcomingDrafts(sport)).flatMap(({ league, events }) => events.flatMap((event): UpcomingSportEvent[] => {
      const start = nextSlotStart(event.slots, event, league.timeZone, now);
      if (start === null) return [];
      const release = sportEventReleaseOf(event, league, now);
      return [{
        id: event.id,
        name: event.name,
        weekName: event.weekName,
        sportLeagueId: league.id,
        ...start,
        setupOpensAt: release.releaseAtKind === SportEventReleaseAtKind.PLANNED ? release.releaseAt : null,
      }];
    }));
    return upcoming.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id));
  }

  /** Null when the league does not exist. */
  async listEvents(sportLeagueId: string): Promise<SportLeagueEventOverview[] | null> {
    const facts = await this.deps.reader.readEventFacts(sportLeagueId);
    return facts === null ? null : buildSportLeagueEvents(facts, this.now());
  }

  /** Null when the league does not exist. */
  async listParticipants(sportLeagueId: string): Promise<SportLeagueParticipantOverview[] | null> {
    const rows = await this.deps.reader.readParticipants(sportLeagueId);
    if (rows === null) return null;
    return rows.map(({ participant, mapping, roster }) => ({
      ...participant,
      roster,
      feedId: mapping?.externalId ?? null,
      lastInFeedAt: mapping?.lastSeenAt ?? null,
      addedBy: mapping === null ? ParticipantAddedBy.ADMIN : ParticipantAddedBy.FEED,
    }));
  }

  /** The league's positions with their provider codes (#2001). Null when the league does not exist. */
  async listPositions(sportLeagueId: string): Promise<SportLeaguePosition[] | null> {
    return this.deps.reader.readPositions(sportLeagueId);
  }

  /** The league's conferences with their divisions and provider codes (#2052). Null when the league does not exist. */
  async listConferences(sportLeagueId: string): Promise<SportLeagueConference[] | null> {
    return this.deps.reader.readConferences(sportLeagueId);
  }

  /**
   * The league's phase and slot definitions with their provider mappings (#2002), in their one
   * order. Null when the league does not exist.
   */
  async getStructure(sportLeagueId: string): Promise<SportLeagueStructure | null> {
    const phases = await this.deps.reader.readStructure(sportLeagueId);
    return phases === null ? null : orderSportLeagueStructure(phases);
  }

  /**
   * The league's Seasons with their provider ids, phases and slots (#2003), latest first, each in
   * play order. Null when the league does not exist.
   */
  async listSeasons(sportLeagueId: string): Promise<SportLeagueSeasonList | null> {
    const seasons = await this.deps.reader.readSeasons(sportLeagueId);
    if (seasons === null) return null;
    const eventIds = [...new Set(seasons.flatMap((season) => season.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots.flatMap((slot) => (slot.sportEventId === null ? [] : [slot.sportEventId]))))))];
    const [events, contestCounts, findings] = await Promise.all([
      this.deps.reader.readSlotEvents(eventIds),
      eventIds.length === 0 ? new Map<string, number>() : this.deps.sportEvents.countContests(eventIds),
      this.deps.findings.countNeedingActionBySubject(sportLeagueId),
    ]);
    // An event deleted after the Seasons were read leaves its slots free in this answer.
    const gone = eventIds.filter((id) => !events.some((event) => event.id === id));
    if (gone.length > 0) this.deps.logger.warn({ sportLeagueId, sportEventIds: gone }, 'sportLeague.seasons.coveringEventGone');
    return {
      seasons: orderSportLeagueSeasons(seasons),
      events: new Map(events.map((event) => [event.id, {
        ...event,
        contestCount: contestCounts.get(event.id) ?? 0,
        openFindingCount: findings.bySportEvent.get(event.id) ?? 0,
      }])),
      openFindingsBySlot: findings.bySeasonSlot,
    };
  }

  /**
   * The Event page's player rows (#2025), by team then player, each with its tier in the player set
   * of the slot played in `seasonSlotId` when one is named (#2054). Null when the event does not exist.
   */
  async listEventPlayerField(sportEventId: string, seasonSlotId?: string): Promise<SportEventPlayerFieldRow[] | null> {
    return this.deps.reader.readEventPlayerField(sportEventId, seasonSlotId);
  }

  /** The Event page's header and sync rows (#1889). Null when the event does not exist. */
  async getEventOverview(sportEventId: string): Promise<SportEventOverview | null> {
    const facts = await this.deps.reader.readEventPageFacts(sportEventId);
    if (facts === null) return null;
    const documentDownloads = await this.deps.documentDownloads.downloadsOf({
      sportLeagueId: facts.league.id,
      sportEventId,
      kinds: loadedDocumentKinds(eventSyncLeagueOf(facts)).filter((kind) => EVENT_SYNC_KINDS.includes(kind)),
    });
    return buildSportEventOverview(facts, { scoresByWebhook: this.scoresByWebhook(facts.league), now: this.now(), documentDownloads });
  }

  /** Whether the webhooks of the provider the league's scores sync reads are on (#3288), so its live scores follow them. */
  private scoresByWebhook(league: SportLeaguePageLeague): boolean {
    const scores = syncProviderOf(league, ProviderSyncKind.SCORES);
    return scores !== null && this.deps.webhooks.isOn(scores.syncProviderSwitch);
  }
}


/**
 * One row per sync kind the league runs, in kind order (the roster sync only where its provider
 * mapping names position codes, #2025; the box score sync only where it offers a contest picking
 * players, #2026): its health by the overview's rule from its latest run,
 * that run, and whether a webhook or the schedule drives it. The live scores of a provider whose
 * webhooks are on follow the webhook; every other sync runs on the one schedule (#1997: the page
 * no longer works out the schedule's next run itself).
 */
export function buildSportLeagueSyncs(
  league: SportLeaguePageLeague,
  latestRuns: readonly SportLeaguePageRun[],
  context: { scoresByWebhook: boolean; syncsRoster: boolean; readsBoxScores: boolean; documentDownloads: DocumentDownloads; rowsOf: SyncRowsOf },
): SportLeagueSync[] {
  return syncKindsRun(context)
    .map((kind): SportLeagueSync => {
      const mapping = syncProviderOf(league, kind);
      const providerCode = mapping?.providerCode ?? null;
      const provider = mapping?.syncProvider ?? null;
      const run = latestRuns.find((candidate) => candidate.kind === kind) ?? null;
      const health = syncHealthOf({
        isActive: league.isActive,
        providerCode,
        runCount: run === null ? 0 : 1,
        failedRunCount: run?.status === ProviderSyncRunStatus.FAILED ? 1 : 0,
      });
      const mode = syncModeOf(kind, provider, providerCode !== null && context.scoresByWebhook);
      const offReason = syncOffReasonOf({ isActive: league.isActive, providerCode });
      const action = offReason !== null || provider === null ? null : syncActionOf(kind, provider, context.rowsOf);
      return {
        kind,
        health,
        mode,
        offReason,
        providerName: provider?.name ?? null,
        action,
        // Asked only for the kinds whose scope the row names (a document that covers one event is read by that event, which only an event's row names).
        documentDownloads: action === SportLeagueSyncAction.LOAD_DOCUMENT ? context.documentDownloads.get(kind) ?? [] : [],
        expectedGapMinutes: provider?.loadExpectations.find((expectation) => expectation.syncKind === kind)?.expectedGapMinutes ?? null,
        lastRun: run === null
          ? null
          : { id: run.id, status: run.status, createdAt: run.createdAt, startedAt: run.startedAt, outcomeCode: run.outcomeCode, errorMessage: run.errorMessage, changedCount: run.changedCount },
      };
    });
}

/** The downloads each kind's row offers, as `ProviderDocumentScopes.downloadsOf` answers them. */
type DocumentDownloads = Awaited<ReturnType<ProviderDocumentScopes['downloadsOf']>>;

/** The kinds a league reads from a provider whose syncs start on a load: the rows that may offer a download. */
function loadedDocumentKinds(league: SportLeaguePageLeague): ProviderSyncKind[] {
  return Object.values(ProviderSyncKind).filter((kind) => syncProviderOf(league, kind)?.syncProvider.startsOnLoad === true);
}

/** Whose Syncs rows are being built: the league's, or one event's. */
const SyncRowsOf = { LEAGUE: 'LEAGUE', EVENT: 'EVENT' } as const;
type SyncRowsOf = (typeof SyncRowsOf)[keyof typeof SyncRowsOf];

/**
 * What runs a sync next: a load alone for a provider whose syncs start on load (#3282), the
 * webhook for the live scores of a provider whose webhooks are on, and the schedule otherwise.
 */
function syncModeOf(kind: ProviderSyncKind, provider: SportLeagueSyncProvider | null, webhooksOn: boolean): SportLeagueSyncMode {
  if (provider?.startsOnLoad === true) return SportLeagueSyncMode.ON_LOAD;
  return kind === ProviderSyncKind.SCORES && webhooksOn ? SportLeagueSyncMode.WEBHOOK : SportLeagueSyncMode.SCHEDULE;
}

/**
 * The one action a sync's row offers (#3282): a load of a document where its provider's syncs
 * start on load; otherwise Sync now, on the league's event list row (the only league sync a root
 * admin starts by hand) and on each of an event's rows.
 */
function syncActionOf(kind: ProviderSyncKind, provider: SportLeagueSyncProvider, rowsOf: SyncRowsOf): SportLeagueSyncAction | null {
  if (provider.startsOnLoad) return SportLeagueSyncAction.LOAD_DOCUMENT;
  return rowsOf === SyncRowsOf.EVENT || kind === ProviderSyncKind.EVENTS ? SportLeagueSyncAction.SYNC_NOW : null;
}

/** Every event of the league, by start then id, with its release, field, issues and last sync. */
export function buildSportLeagueEvents(facts: SportLeagueEventFacts, now: Date): SportLeagueEventOverview[] {
  return facts.events.map((event): SportLeagueEventOverview => {
    const runs = facts.latestRunsByEvent.get(event.id) ?? [];
    const failedRuns = runs.filter((run) => run.status === ProviderSyncRunStatus.FAILED);
    const check = event.lastReleaseCheck;
    const held = event.status === SportEventStatus.DRAFT && check?.outcome === AutoReleaseCheckOutcome.HELD
      ? [{ id: event.id, name: event.name, weekName: event.weekName, checkedAt: check.checkedAt, failedChecks: check.failedChecks }]
      : [];
    const release = sportEventReleaseOf(event, facts.league, now);
    const lastSyncedAt = runs.reduce<Date | null>((latest, run) => (latest === null || run.createdAt > latest ? run.createdAt : latest), null);
    return {
      id: event.id,
      name: event.name,
      weekName: event.weekName,
      sportLeagueSeasonId: event.sportLeagueSeasonId,
      startDate: event.startDate,
      endDate: event.endDate,
      status: event.status,
      ...release,
      lastReleaseCheck: check,
      fieldSize: facts.fieldSizes.get(event.id) ?? null,
      issues: issuesOf(failedRunItemsOf(failedRuns), held),
      lastSyncedAt,
    };
  });
}

/**
 * AUTO when the league releases its synced drafts on its own and the event is synced, else
 * MANUAL. A released event's date is when it was released; an automatic draft's is when its
 * league's window opens: its next slot to start (`nextSlotToStart`, #2049) less the window. A
 * manual draft, an automatic one with no slot ahead, or an event released before release times
 * were kept, has none.
 */
export function sportEventReleaseOf(event: SportLeaguePageEvent, league: SportLeaguePageLeague, now: Date): Pick<SportLeagueEventOverview, 'releaseMode' | 'releaseAt' | 'releaseAtKind'> {
  const days = league.isActive ? league.autoReleaseDaysBeforeStart : null;
  const synced = !event.isTestData;
  const releaseMode = days !== null && synced ? SportEventReleaseMode.AUTO : SportEventReleaseMode.MANUAL;
  if (event.status !== SportEventStatus.DRAFT) {
    return event.releasedAt === null
      ? { releaseMode, releaseAt: null, releaseAtKind: null }
      : { releaseMode, releaseAt: event.releasedAt, releaseAtKind: SportEventReleaseAtKind.ACTUAL };
  }
  const nextStart = releaseMode === SportEventReleaseMode.AUTO ? nextSlotToStart(event.slots, event, league.timeZone, now) : null;
  if (nextStart !== null && days !== null) {
    return { releaseMode, releaseAt: autoReleaseWindowOpensAt(nextStart, days), releaseAtKind: SportEventReleaseAtKind.PLANNED };
  }
  return { releaseMode, releaseAt: null, releaseAtKind: null };
}

/** The league as an event's syncs read it: an event no provider syncs reads as a league no provider syncs (every row OFF, nothing scheduled). */
function eventSyncLeagueOf({ league, event }: Pick<SportEventPageFacts, 'league' | 'event'>): SportLeaguePageLeague {
  return event.isTestData ? { ...league, syncProviders: [] } : league;
}

/** The syncs that run on one event: its field and its live scores and results. The event list is the league's. */
const EVENT_SYNC_KINDS: readonly ProviderSyncKind[] = [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES];

/**
 * One event's overview (#1889), by the League page's rules: its field and scores syncs from its
 * own latest runs (all OFF for an event no provider syncs, such as one an admin made in a synced
 * league), its health from those runs, its issues and release as its League page row has them,
 * and the value its active field is ordered by for tiers (`fieldOrderDecision` over its tier
 * profile's sources, which its pricing profile's start with too).
 */
export function buildSportEventOverview(
  facts: SportEventPageFacts,
  context: { scoresByWebhook: boolean; now: Date; documentDownloads: DocumentDownloads },
): SportEventOverview {
  const { league, event, latestRuns } = facts;
  const synced = !event.isTestData;
  const syncLeague = eventSyncLeagueOf(facts);
  const eventRuns = latestRuns.filter((run) => EVENT_SYNC_KINDS.includes(run.kind));
  const syncs = buildSportLeagueSyncs(syncLeague, eventRuns, { ...context, syncsRoster: false, readsBoxScores: false, rowsOf: SyncRowsOf.EVENT }).filter((sync) => EVENT_SYNC_KINDS.includes(sync.kind));
  const failedRuns = eventRuns.filter((run) => run.status === ProviderSyncRunStatus.FAILED);
  const check = event.lastReleaseCheck;
  const held = event.status === SportEventStatus.DRAFT && check?.outcome === AutoReleaseCheckOutcome.HELD
    ? [{ id: event.id, name: event.name, weekName: event.weekName, checkedAt: check.checkedAt, failedChecks: check.failedChecks }]
    : [];
  const active = facts.field.filter((row) => row.status === SportEventParticipantStatus.ACTIVE);
  const decision = active.length === 0 ? null : fieldOrderDecision(active, league.tierSources);
  return {
    syncHealth: syncHealthOf({
      isActive: syncLeague.isActive,
      providerCode: synced ? syncProviderOf(league, ProviderSyncKind.EVENTS)?.providerCode ?? null : null,
      runCount: eventRuns.length,
      failedRunCount: failedRuns.length,
    }),
    syncs,
    issues: issuesOf(failedRunItemsOf(failedRuns), held),
    ...sportEventReleaseOf(event, league, context.now),
    tierOrderBasis: decision?.basis ?? null,
    tierOrderCoversField: decision?.coversField ?? true,
    tierOrderSources: [...league.tierSources],
    fieldFeed: facts.field.map((row) => ({
      sportEventParticipantId: row.id,
      feedId: row.mapping?.externalId ?? null,
      lastInFeedAt: row.mapping?.lastSeenAt ?? null,
    })),
    eventPagePath: facts.eventPagePath,
  };
}
