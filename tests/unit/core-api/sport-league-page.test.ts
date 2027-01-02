/**
 * The root admin's League page (#1865): each sync's health, latest run and next run; each
 * event's release, field, issues and last sync; each participant's feed id and who added it.
 * Computed from the facts the reader gathers, and sent as the API's rows.
 */
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { expect } from '@jest/globals';
import {
  AutoReleaseCheckOutcome,
  FieldOrderBasis,
  ParticipantAddedBy,
  ProviderDocumentDownload,
  ProviderSyncKind,
  ProviderSyncRunStatus,
  ReleaseCheckKey,
  SeasonSlotStatus,
  Sport,
  SportEventReleaseAtKind,
  SportEventReleaseMode,
  SportEventStatus,
  SportLeagueIssueType,
  SportLeagueSyncHealth,
  SportLeagueSyncAction,
  SportLeagueSyncMode,
  type SportLeagueSyncProvider,
  SportLeagueSyncOffReason,
  syncProviderOf, ProviderCode, StartPrecision, type SportLeagueSeasonDetail, type SportLeagueSeasonCompetitionSlot, LeaguePhase, SeasonCompetitionStatus, SeriesFormat, SlotKind, SlotPairing } from '@poolmaster/shared/domain';
import type { SportEventPageFacts, SportEventPageFieldRow, SportLeagueEventFacts, SportLeaguePageEvent, SportLeaguePageLeague, SportLeaguePageParticipant, SportLeaguePageRun } from '@poolmaster/shared/db';
import type { SportLeaguePageReads } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-page-reader';
import {
  SportEventOverviewDtoSchema,
  SportLeagueEventOverviewDtoSchema,
  SportLeagueParticipantOverviewDtoSchema,
  SportLeagueSyncListResponseSchema,
} from '@poolmaster/shared/dto/sport-catalog.dto';
import {
  mapSportEventOverviewToDto,
  mapSportLeagueEventOverviewToDto,
  mapSportLeagueParticipantOverviewToDto,
  mapSportLeagueSyncsToResponse,
} from '../../../packages/core-api/src/mappers';
import {
  buildSportEventOverview,
  buildSportLeagueEvents,
  buildSportLeagueSyncs,
  SportLeaguePageService,
} from '../../../packages/core-api/src/modules/sport-catalog/sport-league-page';
import { pageSyncProviders } from '../../support/selected-mapping';

const NOW = new Date('2027-04-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

/** A provider the API calls on a schedule, and one whose syncs start on a load of a document. */
const CALLED_PROVIDER: SportLeagueSyncProvider = { providerId: 'provider-1', providerLeagueId: 'provider-league-1', name: 'BALLDONTLIE', startsOnLoad: false, namesOurKeys: false, loadExpectations: [] };
const LOADED_PROVIDER: SportLeagueSyncProvider = { providerId: 'provider-2', providerLeagueId: 'provider-league-2', name: 'Poolmaster documents', startsOnLoad: true, namesOurKeys: true, loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 }] };

function league(overrides: Partial<SportLeaguePageLeague> = {}): SportLeaguePageLeague {
  return {
    id: 'mlb', sport: Sport.BASEBALL, isActive: true, timeZone: 'America/New_York',
    syncProviders: pageSyncProviders(CALLED_PROVIDER), autoReleaseDaysBeforeStart: 7,
    ...overrides,
  };
}

function run(kind: ProviderSyncKind, overrides: Partial<SportLeaguePageRun> = {}): SportLeaguePageRun {
  return {
    id: `${kind.toLowerCase()}-run`, kind, status: ProviderSyncRunStatus.COMPLETED, createdAt: at('2027-04-15T10:00:00.000Z'),
    startedAt: at('2027-04-15T10:00:05.000Z'), outcomeCode: null, errorMessage: null, changedCount: 3, ...overrides,
  };
}

function pageEvent(overrides: Partial<SportLeaguePageEvent> = {}): SportLeaguePageEvent {
  return {
    id: 'e1', name: 'Opening Day', weekName: null, sportLeagueSeasonId: '6e1d2c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f', startDate: at('2027-04-20T17:00:00.000Z'), endDate: null,
    status: SportEventStatus.DRAFT, isTestData: false, kindSyncProviders: [], releasedAt: null, lastReleaseCheck: null,
    slots: [{ startsAt: at('2027-04-20T17:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, isTestData: false }],
    ...overrides,
  };
}

function eventFacts(overrides: Partial<SportLeagueEventFacts> = {}): SportLeagueEventFacts {
  return { league: league(), events: [pageEvent()], fieldSizes: new Map(), latestRunsByEvent: new Map(), ...overrides };
}

function fieldRow(overrides: Partial<SportEventPageFieldRow> = {}): SportEventPageFieldRow {
  return { id: 'sep1', status: 'ACTIVE', oddsToWin: null, seedNumber: null, ranking: null, name: 'Aaron Judge', mapping: null, ...overrides };
}

function eventPageFacts(overrides: Partial<SportEventPageFacts> = {}): SportEventPageFacts {
  return { league: league(), tierSources: [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING], event: pageEvent(), latestRuns: [], field: [], eventPagePath: null, ...overrides };
}

const context = { scoresByWebhook: false, syncsRoster: false, readsBoxScores: false, rowsOf: 'LEAGUE' as const, now: NOW, downloads: new Map<ProviderSyncKind, ProviderDocumentDownload>() };

describe('buildSportLeagueSyncs', () => {
  it('reports every sync kind in order, each with its latest run and its health from that run', () => {
    const syncs = buildSportLeagueSyncs(league(), [
      run(ProviderSyncKind.SCORES, { createdAt: at('2027-04-15T11:58:00.000Z') }),
      run(ProviderSyncKind.EVENTS, { status: ProviderSyncRunStatus.FAILED, changedCount: null, errorMessage: 'Rate limited.' }),
    ], context);

    expect(syncs.map((sync) => [sync.kind, sync.health])).toEqual([
      [ProviderSyncKind.EVENTS, SportLeagueSyncHealth.ERROR],
      [ProviderSyncKind.FIELD, SportLeagueSyncHealth.NOT_RUN_YET],
      [ProviderSyncKind.SCORES, SportLeagueSyncHealth.OK],
    ]);
    expect(syncs[0]).toMatchObject({ mode: SportLeagueSyncMode.SCHEDULE, lastRun: { id: 'events-run', outcomeCode: null, errorMessage: 'Rate limited.', changedCount: null } });
    expect(syncs[1]).toMatchObject({ lastRun: null });
  });

  it('lists the roster sync after the others for a league whose provider mapping names position codes, and not for one whose mapping names none', () => {
    expect(buildSportLeagueSyncs(league(), [], { ...context, syncsRoster: true }).map((sync) => sync.kind)).toEqual([
      ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES, ProviderSyncKind.ROSTER,
    ]);
    expect(buildSportLeagueSyncs(league(), [], context).map((sync) => sync.kind)).not.toContain(ProviderSyncKind.ROSTER);
  });

  it('lists the box score sync last for a league offering a contest that picks players, and not for one offering none', () => {
    expect(buildSportLeagueSyncs(league(), [], { ...context, syncsRoster: true, readsBoxScores: true }).map((sync) => sync.kind)).toEqual([
      ProviderSyncKind.EVENTS, ProviderSyncKind.FIELD, ProviderSyncKind.SCORES, ProviderSyncKind.ROSTER, ProviderSyncKind.BOX_SCORES,
    ]);
    expect(buildSportLeagueSyncs(league(), [], context).map((sync) => sync.kind)).not.toContain(ProviderSyncKind.BOX_SCORES);
  });

  it('leaves the live scores of a provider whose webhook is on to the webhook, and every other sync to the schedule', () => {
    const syncs = buildSportLeagueSyncs(league(), [], { ...context, scoresByWebhook: true });

    expect(syncs.map((sync) => sync.mode)).toEqual([SportLeagueSyncMode.SCHEDULE, SportLeagueSyncMode.SCHEDULE, SportLeagueSyncMode.WEBHOOK]);
  });

  it('reads every sync OFF for a league that is off or has no provider', () => {
    const off = buildSportLeagueSyncs(league({ isActive: false }), [], context);
    const unsynced = buildSportLeagueSyncs(league({ syncProviders: [] }), [], context);

    expect(off.map((sync) => sync.health)).toEqual([SportLeagueSyncHealth.OFF, SportLeagueSyncHealth.OFF, SportLeagueSyncHealth.OFF]);
    expect(unsynced.every((sync) => sync.health === SportLeagueSyncHealth.OFF)).toBe(true);
  });

  it('says why each sync is off: the league being off before a missing provider, and no reason while it runs', () => {
    const offWithNoProvider = buildSportLeagueSyncs(league({ isActive: false, syncProviders: [] }), [], context);
    const unsynced = buildSportLeagueSyncs(league({ syncProviders: [] }), [], context);
    const synced = buildSportLeagueSyncs(league(), [], context);

    expect(offWithNoProvider.every((sync) => sync.offReason === SportLeagueSyncOffReason.LEAGUE_OFF)).toBe(true);
    expect(unsynced.every((sync) => sync.offReason === SportLeagueSyncOffReason.NO_PROVIDER)).toBe(true);
    expect(synced.every((sync) => sync.offReason === null)).toBe(true);
  });

  it('offers Sync now on the league\'s event list row alone for a provider the API calls, and on each of an event\'s rows (#3282)', () => {
    const ofLeague = buildSportLeagueSyncs(league(), [], { ...context, syncsRoster: true });
    const ofEvent = buildSportLeagueSyncs(league(), [], { ...context, rowsOf: 'EVENT' });

    expect(ofLeague.map((sync) => sync.action)).toEqual([SportLeagueSyncAction.SYNC_NOW, null, null, null]);
    expect(ofEvent.every((sync) => sync.action === SportLeagueSyncAction.SYNC_NOW)).toBe(true);
    expect(ofLeague.every((sync) => sync.providerName === 'BALLDONTLIE' && sync.expectedGapMinutes === null)).toBe(true);
  });

  it('offers a load of a document on every row of a provider whose syncs start on load, which no schedule or webhook runs, with each kind\'s expected gap (#3282)', () => {
    const loaded = league({ syncProviders: pageSyncProviders(LOADED_PROVIDER) });
    const syncs = buildSportLeagueSyncs(loaded, [], { ...context, syncsRoster: true, scoresByWebhook: true });

    expect(syncs.every((sync) => sync.action === SportLeagueSyncAction.LOAD_DOCUMENT && sync.mode === SportLeagueSyncMode.ON_LOAD)).toBe(true);
    expect(syncs.map((sync) => [sync.kind, sync.expectedGapMinutes])).toEqual([
      [ProviderSyncKind.EVENTS, null], [ProviderSyncKind.FIELD, null], [ProviderSyncKind.SCORES, 30], [ProviderSyncKind.ROSTER, null],
    ]);
    expect(buildSportLeagueSyncs(loaded, [], { ...context, rowsOf: 'EVENT' }).every((sync) => sync.action === SportLeagueSyncAction.LOAD_DOCUMENT)).toBe(true);
  });

  it('sends each row the one document download it is given, only where the row offers a load (#3283)', () => {
    const loaded = league({ syncProviders: pageSyncProviders(LOADED_PROVIDER) });
    const downloads = new Map<ProviderSyncKind, ProviderDocumentDownload>([[ProviderSyncKind.EVENTS, ProviderDocumentDownload.LAST_LOADED], [ProviderSyncKind.ROSTER, ProviderDocumentDownload.SAMPLE]]);
    const all = { ...context, syncsRoster: true, readsBoxScores: true, downloads };

    const ofLeague = buildSportLeagueSyncs(loaded, [], all);
    const called = buildSportLeagueSyncs(league(), [], { ...all, syncsRoster: true });

    expect(ofLeague.map((sync) => [sync.kind, sync.documentDownload])).toEqual([
      [ProviderSyncKind.EVENTS, ProviderDocumentDownload.LAST_LOADED], [ProviderSyncKind.FIELD, null], [ProviderSyncKind.SCORES, null], [ProviderSyncKind.ROSTER, ProviderDocumentDownload.SAMPLE], [ProviderSyncKind.BOX_SCORES, null],
    ]);
    expect(called.every((sync) => sync.documentDownload === null)).toBe(true);
  });

  it('offers nothing, and names no provider, on the rows of a league that is off or that no provider syncs (#3282)', () => {
    const off = buildSportLeagueSyncs(league({ isActive: false, syncProviders: pageSyncProviders(LOADED_PROVIDER) }), [], context);
    const unsynced = buildSportLeagueSyncs(league({ syncProviders: [] }), [], context);

    expect(off.every((sync) => sync.action === null)).toBe(true);
    expect(unsynced.every((sync) => sync.action === null && sync.providerName === null && sync.expectedGapMinutes === null)).toBe(true);
  });

  it('sends the syncs and their provider in the shape the contract declares: the provider with its whole set of expected gaps and whether identity mappings are offered', () => {
    const provider = { ...LOADED_PROVIDER, providerId: '5d0c2a8e-0f7b-4f43-8f0c-6a8d3c1f2b10', providerLeagueId: '0a4b7c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d' };
    const syncs = buildSportLeagueSyncs(league({ syncProviders: pageSyncProviders(provider) }), [run(ProviderSyncKind.FIELD, { id: '9b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d32' })], context);

    const response = SportLeagueSyncListResponseSchema.parse(mapSportLeagueSyncsToResponse({ provider, offersIdentityMappings: true, syncs }));

    expect(response.provider).toEqual({
      providerId: provider.providerId,
      providerLeagueId: provider.providerLeagueId,
      name: provider.name,
      loadExpectations: provider.loadExpectations.map(({ syncKind, expectedGapMinutes }) => ({ syncKind, expectedGapMinutes })),
      offersIdentityMappings: true,
    });
    expect(response.syncs).toHaveLength(syncs.length);
    expect(SportLeagueSyncListResponseSchema.parse(mapSportLeagueSyncsToResponse({ provider: null, offersIdentityMappings: false, syncs })).provider).toBeNull();
  });
});

describe('buildSportLeagueEvents', () => {
  it('plans an automatic draft\'s release for its next slot\'s start less its league\'s window', () => {
    const [row] = buildSportLeagueEvents(eventFacts(), NOW);

    expect(row).toMatchObject({ releaseMode: SportEventReleaseMode.AUTO, releaseAtKind: SportEventReleaseAtKind.PLANNED });
    expect(row.releaseAt).toEqual(new Date(at('2027-04-20T17:00:00.000Z').getTime() - 7 * DAY));
  });

  it('dates a released event by its release, automatic or not', () => {
    const releasedAt = at('2027-04-13T17:00:00.000Z');
    const [auto, manual] = buildSportLeagueEvents(eventFacts({
      events: [
        pageEvent({ status: SportEventStatus.SCHEDULED, releasedAt }),
        pageEvent({ id: 'e2', status: SportEventStatus.SCHEDULED, releasedAt, isTestData: true }),
      ],
    }), NOW);

    expect(auto).toMatchObject({ releaseMode: SportEventReleaseMode.AUTO, releaseAt: releasedAt, releaseAtKind: SportEventReleaseAtKind.ACTUAL });
    expect(manual).toMatchObject({ releaseMode: SportEventReleaseMode.MANUAL, releaseAt: releasedAt, releaseAtKind: SportEventReleaseAtKind.ACTUAL });
  });

  it('plans a draft whose first slot already started for its next slot to start less the window, and gives one with no slot ahead no date (#2049)', () => {
    const started = { startsAt: at('2027-04-14T17:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.COMPLETED, isTestData: false };
    const later = { startsAt: at('2027-04-25T17:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, isTestData: false };
    const [withLater, allStarted] = buildSportLeagueEvents(eventFacts({
      events: [pageEvent({ slots: [started, later] }), pageEvent({ id: 'e2', slots: [started] })],
    }), NOW);

    expect(withLater).toMatchObject({ releaseAtKind: SportEventReleaseAtKind.PLANNED, releaseAt: new Date(later.startsAt.getTime() - 7 * DAY) });
    expect(allStarted).toMatchObject({ releaseMode: SportEventReleaseMode.AUTO, releaseAt: null, releaseAtKind: null });
  });

  it('gives a manual draft, and an event released before release times were kept, no release date', () => {
    const [unsynced, offLeague, oldRelease] = [
      buildSportLeagueEvents(eventFacts({ events: [pageEvent({ isTestData: true })] }), NOW)[0],
      buildSportLeagueEvents(eventFacts({ league: league({ autoReleaseDaysBeforeStart: null }) }), NOW)[0],
      buildSportLeagueEvents(eventFacts({ events: [pageEvent({ status: SportEventStatus.COMPLETED })] }), NOW)[0],
    ];

    expect(unsynced).toMatchObject({ releaseMode: SportEventReleaseMode.MANUAL, releaseAt: null, releaseAtKind: null });
    expect(offLeague).toMatchObject({ releaseMode: SportEventReleaseMode.MANUAL, releaseAt: null });
    expect(oldRelease).toMatchObject({ releaseAt: null, releaseAtKind: null });
  });

  it('gives an event its own SYNC and RELEASE issues, its field size and its last sync', () => {
    const check = { checkedAt: at('2027-04-15T11:00:00.000Z'), outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED] };
    const [row] = buildSportLeagueEvents(eventFacts({
      events: [pageEvent({ lastReleaseCheck: check })],
      fieldSizes: new Map([['e1', 26]]),
      latestRunsByEvent: new Map([['e1', [
        run(ProviderSyncKind.SCORES, { status: ProviderSyncRunStatus.FAILED, createdAt: at('2027-04-15T11:30:00.000Z') }),
        run(ProviderSyncKind.FIELD),
      ]]]),
    }), NOW);

    expect(row.issues.map((issue) => [issue.type, issue.count])).toEqual([
      [SportLeagueIssueType.SYNC, 1],
      [SportLeagueIssueType.RELEASE, 1],
    ]);
    expect(row).toMatchObject({ fieldSize: 26, lastSyncedAt: at('2027-04-15T11:30:00.000Z'), lastReleaseCheck: check });
  });

  it('gives an event with no runs, no field and nothing wrong no issues, no field size and no last sync', () => {
    const [row] = buildSportLeagueEvents(eventFacts(), NOW);

    expect(row).toMatchObject({ issues: [], fieldSize: null, lastSyncedAt: null });
  });

  it('sends each event in the shape the contract declares', () => {
    const [row] = buildSportLeagueEvents(eventFacts({ events: [pageEvent({ id: '7b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d32', lastReleaseCheck: { checkedAt: NOW, outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.FIELD_LOADED] } })] }), NOW);

    expect(SportLeagueEventOverviewDtoSchema.parse(mapSportLeagueEventOverviewToDto(row))).toBeTruthy();
  });
});

describe('buildSportEventOverview', () => {
  it('reports the event\'s field and scores syncs from its own runs, never the league\'s event list', () => {
    const overview = buildSportEventOverview(eventPageFacts({
      latestRuns: [run(ProviderSyncKind.FIELD), run(ProviderSyncKind.SCORES), run(ProviderSyncKind.EVENTS)],
    }), context);

    expect(overview.syncs.map((sync) => [sync.kind, sync.health, sync.lastRun?.id])).toEqual([
      [ProviderSyncKind.FIELD, SportLeagueSyncHealth.OK, 'field-run'],
      [ProviderSyncKind.SCORES, SportLeagueSyncHealth.OK, 'scores-run'],
    ]);
    expect(overview.syncHealth).toBe(SportLeagueSyncHealth.OK);
  });

  it('reads ERROR with a SYNC issue when the event\'s latest field or scores run failed, and NOT_RUN_YET before any run', () => {
    const failed = buildSportEventOverview(eventPageFacts({ latestRuns: [run(ProviderSyncKind.FIELD, { status: ProviderSyncRunStatus.FAILED })] }), context);
    const fresh = buildSportEventOverview(eventPageFacts(), context);

    expect(failed.syncHealth).toBe(SportLeagueSyncHealth.ERROR);
    expect(failed.issues.map((issue) => [issue.type, issue.count])).toEqual([[SportLeagueIssueType.SYNC, 1]]);
    expect(fresh).toMatchObject({ syncHealth: SportLeagueSyncHealth.NOT_RUN_YET, issues: [] });
  });

  it('reads every sync OFF for an event no provider syncs, as a test event in a synced league', () => {
    const overview = buildSportEventOverview(eventPageFacts({ event: pageEvent({ isTestData: true }) }), context);

    expect(overview.syncHealth).toBe(SportLeagueSyncHealth.OFF);
    expect(overview.syncs.map((sync) => sync.health)).toEqual([SportLeagueSyncHealth.OFF, SportLeagueSyncHealth.OFF]);
    expect(overview.releaseMode).toBe(SportEventReleaseMode.MANUAL);
  });

  it('gives a held draft its RELEASE issue and an automatic draft its planned release, its start less the league\'s window', () => {
    const check = { checkedAt: at('2027-04-15T11:00:00.000Z'), outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED] };
    const overview = buildSportEventOverview(eventPageFacts({ event: pageEvent({ lastReleaseCheck: check }) }), context);

    expect(overview.issues.map((issue) => issue.type)).toEqual([SportLeagueIssueType.RELEASE]);
    expect(overview).toMatchObject({
      releaseMode: SportEventReleaseMode.AUTO,
      releaseAt: new Date(at('2027-04-20T17:00:00.000Z').getTime() - 7 * DAY),
      releaseAtKind: SportEventReleaseAtKind.PLANNED,
    });
  });

  it('orders the active field by the first value every active participant has, ignoring a withdrawn one without it', () => {
    const overview = buildSportEventOverview(eventPageFacts({
      field: [fieldRow({ oddsToWin: 5, ranking: 1 }), fieldRow({ id: 'sep2', oddsToWin: 12 }), fieldRow({ id: 'sep3', status: 'WITHDRAWN' })],
    }), context);

    expect(overview).toMatchObject({ tierOrderBasis: FieldOrderBasis.ODDS, tierOrderCoversField: true });
  });

  it('orders by the league tier profile\'s own first source, seed, though every participant has odds, and says the sources', () => {
    const sources = [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING];
    const overview = buildSportEventOverview(eventPageFacts({
      tierSources: sources,
      field: [fieldRow({ oddsToWin: 5, seedNumber: 2 }), fieldRow({ id: 'sep2', oddsToWin: 12, seedNumber: 1 })],
    }), context);

    expect(overview).toMatchObject({ tierOrderBasis: FieldOrderBasis.SEED, tierOrderCoversField: true, tierOrderSources: sources });
  });

  it('names the first value anyone has when none covers the field, and no basis with no active field', () => {
    const partial = buildSportEventOverview(eventPageFacts({ field: [fieldRow({ seedNumber: 1 }), fieldRow({ id: 'sep2' })] }), context);
    const empty = buildSportEventOverview(eventPageFacts({ field: [fieldRow({ status: 'WITHDRAWN' })] }), context);

    expect(partial).toMatchObject({ tierOrderBasis: FieldOrderBasis.SEED, tierOrderCoversField: false });
    expect(empty).toMatchObject({ tierOrderBasis: null, tierOrderCoversField: true });
  });

  it('gives every field row, withdrawn ones too, its feed id and when the feed last listed it', () => {
    const seen = at('2027-04-15T09:00:00.000Z');
    const overview = buildSportEventOverview(eventPageFacts({
      field: [fieldRow({ mapping: { externalId: 'mlb-player-592450', lastSeenAt: seen } }), fieldRow({ id: 'sep2', status: 'WITHDRAWN' })],
    }), context);

    expect(overview.fieldFeed).toEqual([
      { sportEventParticipantId: 'sep1', feedId: 'mlb-player-592450', lastInFeedAt: seen },
      { sportEventParticipantId: 'sep2', feedId: null, lastInFeedAt: null },
    ]);
  });

  it('carries the path of the event page offering its series, and null when no page offers it', () => {
    expect(buildSportEventOverview(eventPageFacts({ eventPagePath: '/play/baseball/world-series' }), context).eventPagePath).toBe('/play/baseball/world-series');
    expect(buildSportEventOverview(eventPageFacts(), context).eventPagePath).toBeNull();
  });

  it('sends the overview in the shape the contract declares', () => {
    const overview = buildSportEventOverview(eventPageFacts({
      latestRuns: [run(ProviderSyncKind.FIELD, { id: '7b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d32' })],
      field: [fieldRow({ id: '7b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d33', mapping: { externalId: 'x', lastSeenAt: NOW } })],
    }), context);

    expect(SportEventOverviewDtoSchema.parse(mapSportEventOverviewToDto(overview))).toBeTruthy();
  });
});

describe('SportLeaguePageService', () => {
  const participant = {
    id: '7b2eac0a-7c2a-4e3a-9f65-4b8a0a5a6d32', name: 'Aaron Judge', participantType: 'INDIVIDUAL' as const, shortName: null, nationality: 'USA',
    abbreviation: null, ranking: 1, createdAt: NOW,
  };
  const service = (rows: SportLeaguePageParticipant[] | null) => new SportLeaguePageService({ ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => new Date(),
    reader: makeReader(rows),
    webhooks: { isOn: () => false },
  });

  it('marks a participant with a provider mapping added by the feed, with its feed id and when the feed last listed it, and one without added by an admin', async () => {
    const seen = at('2027-04-15T09:00:00.000Z');
    const rows = await service([
      { participant, mapping: { externalId: 'mlb-player-592450', lastSeenAt: seen }, roster: null },
      { participant: { ...participant, id: 'admin-added' }, mapping: null, roster: null },
    ]).listParticipants('mlb');

    expect(rows?.map((row) => [row.addedBy, row.feedId, row.lastInFeedAt])).toEqual([
      [ParticipantAddedBy.FEED, 'mlb-player-592450', seen],
      [ParticipantAddedBy.ADMIN, null, null],
    ]);
    expect(rows?.[0] && SportLeagueParticipantOverviewDtoSchema.parse(mapSportLeagueParticipantOverviewToDto(rows[0]))).toBeTruthy();
  });

  it('leaves a league\'s live scores to the webhook by its provider row read with the league: on only while the switch says that row\'s webhooks are on (#3383)', async () => {
    const asked: unknown[] = [];
    const reader = makeReader([]);
    const syncsOf = (on: boolean) => new SportLeaguePageService({ ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => new Date(), reader, webhooks: { isOn: (provider) => { asked.push(provider); return on; } } }).listSyncs('mlb');

    const on = await syncsOf(true);
    const off = await syncsOf(false);

    expect(on?.syncs.find((sync) => sync.kind === ProviderSyncKind.SCORES)?.mode).toBe(SportLeagueSyncMode.WEBHOOK);
    expect(off?.syncs.find((sync) => sync.kind === ProviderSyncKind.SCORES)?.mode).toBe(SportLeagueSyncMode.SCHEDULE);
    const scoresSwitch = syncProviderOf(league(), ProviderSyncKind.SCORES)?.syncProviderSwitch;
    expect(asked).toEqual([scoresSwitch, scoresSwitch]);
  });

  it('offers the identity mappings while any sync reads a provider naming our keys, even when the events provider is a licensed feed, and not when none does (#3288)', async () => {
    const events = pageSyncProviders(CALLED_PROVIDER);
    const scoresFromDocuments = pageSyncProviders(LOADED_PROVIDER, ProviderCode.POOLMASTER).find((row) => row.syncKind === ProviderSyncKind.SCORES);
    const split = [...events.filter((row) => row.syncKind !== ProviderSyncKind.SCORES), ...(scoresFromDocuments === undefined ? [] : [scoresFromDocuments])];
    const syncsOf = (syncProviders: SportLeaguePageLeague['syncProviders']) => new SportLeaguePageService({ ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) },
      now: () => new Date(),
      reader: { ...makeReader([]), readSyncFacts: () => Promise.resolve({ league: league({ syncProviders }), latestRuns: [], syncsRoster: false, readsBoxScores: false }) },
      webhooks: { isOn: () => false },
    }).listSyncs('mlb');

    const splitSyncs = await syncsOf(split);
    expect(splitSyncs?.offersIdentityMappings).toBe(true);
    expect(splitSyncs?.provider?.name).toBe(CALLED_PROVIDER.name);
    expect((await syncsOf(events))?.offersIdentityMappings).toBe(false);
  });

  it('asks for the downloads of a league\'s rows only for the kinds whose documents cover a Season, and sends what it is answered on those rows (#3283)', async () => {
    const loaded = league({ syncProviders: pageSyncProviders(LOADED_PROVIDER) });
    const downloadsOf = jest.fn((_asked: unknown) => Promise.resolve(new Map([[ProviderSyncKind.EVENTS, ProviderDocumentDownload.SAMPLE]])));
    const reader = { ...makeReader([]), readSyncFacts: () => Promise.resolve({ league: loaded, latestRuns: [], syncsRoster: true, readsBoxScores: false }) };

    const syncs = await new SportLeaguePageService({ ...noSeasonListCounts(), documentScopes: { downloadsOf }, now: () => new Date(), reader, webhooks: { isOn: () => false } }).listSyncs('mlb');

    expect(downloadsOf).toHaveBeenCalledWith({ sportLeagueId: 'mlb', sportEventId: null, kinds: [ProviderSyncKind.EVENTS, ProviderSyncKind.ROSTER] });
    expect(syncs?.syncs.find((sync) => sync.kind === ProviderSyncKind.EVENTS)?.documentDownload).toBe(ProviderDocumentDownload.SAMPLE);
  });

  it('asks for the downloads of an event\'s rows by the event, for its field and scores, and for none of a test event (#3283)', async () => {
    const loaded = league({ syncProviders: pageSyncProviders(LOADED_PROVIDER) });
    const downloadsOf = jest.fn((_asked: unknown) => Promise.resolve(new Map([[ProviderSyncKind.SCORES, ProviderDocumentDownload.LAST_LOADED]])));
    const pageOf = (event: SportLeaguePageEvent) => new SportLeaguePageService({ ...noSeasonListCounts(),
      documentScopes: { downloadsOf }, now: () => NOW, webhooks: { isOn: () => false },
      reader: { ...makeReader([]), readEventPageFacts: () => Promise.resolve(eventPageFacts({ league: loaded, event })) },
    }).getEventOverview(event.id);

    const overview = await pageOf(pageEvent());
    await pageOf(pageEvent({ id: 'e-test', isTestData: true }));

    expect(downloadsOf).toHaveBeenNthCalledWith(1, { sportLeagueId: 'mlb', sportEventId: 'e1', kinds: [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] });
    expect(downloadsOf).toHaveBeenNthCalledWith(2, { sportLeagueId: 'mlb', sportEventId: 'e-test', kinds: [] });
    expect(overview?.syncs.map((sync) => [sync.kind, sync.documentDownload])).toEqual([[ProviderSyncKind.FIELD, null], [ProviderSyncKind.SCORES, ProviderDocumentDownload.LAST_LOADED]]);
  });

  it('asks the switch nothing for a league no provider syncs, whose live scores are on the schedule', async () => {
    const isOn = jest.fn(() => true);
    const reader = { ...makeReader([]), readSyncFacts: () => Promise.resolve({ league: league({ syncProviders: [] }), latestRuns: [], syncsRoster: false, readsBoxScores: false }) };

    const syncs = await new SportLeaguePageService({ ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => new Date(), reader, webhooks: { isOn } }).listSyncs('mlb');

    expect(syncs?.syncs.find((sync) => sync.kind === ProviderSyncKind.SCORES)?.mode).toBe(SportLeagueSyncMode.SCHEDULE);
    expect(isOn).not.toHaveBeenCalled();
  });

  it('lists a sport league\'s Seasons latest first, whatever order the reader gives them in', async () => {
    const season = (id: string, year: number) => ({
      id, sportLeagueId: 'mlb', name: String(year), championshipYear: year,
      startsAt: new Date(Date.UTC(year, 2, 1)), endsAt: new Date(Date.UTC(year, 10, 1)),
      isCurrent: false, readBySync: false, scheduleState: null, providerMappings: [], phases: [],
    });
    const reader = { ...makeReader([]), readSeasons: () => Promise.resolve([season('s2025', 2025), season('s2026', 2026)]) };
    const seasons = await new SportLeaguePageService({ ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => new Date(), reader, webhooks: { isOn: () => false } }).listSeasons('mlb');

    expect(seasons?.seasons.map((each) => each.id)).toEqual(['s2026', 's2025']);
  });

  it('gives each covering event once with its contest and findings counts, asked of their owners for exactly the events the Seasons\' slots name, and the slots\' findings counts (#3409)', async () => {
    const slotOf = (id: string, sportEventId: string | null): SportLeagueSeasonCompetitionSlot => ({
      id, slotDefinitionId: `def-${id}`, key: id, slotKind: SlotKind.WEEK, weekNumber: null, name: null,
      startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, locksAt: null, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1,
      pairing: SlotPairing.FIXED, isTestData: false, label: null, window: null, sportEventId, placedByWindow: false, placedByConfirmedGames: false, bracketSeatCount: 0,
    });
    const season: SportLeagueSeasonDetail = {
      id: 's2026', sportLeagueId: 'mlb', name: '2026', championshipYear: 2026, startsAt: NOW, endsAt: NOW, isCurrent: true, readBySync: true, scheduleState: null, providerMappings: [],
      phases: [{
        id: 'p', phase: LeaguePhase.POSTSEASON, isSynced: true, status: SeasonCompetitionStatus.SCHEDULED,
        competitions: [{ id: 'c', sportLeagueCompetitionId: 'c', code: 'PLAYOFFS', orderIndex: 1, status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null, championName: null, slots: [slotOf('semi', 'final'), slotOf('last', 'final'), slotOf('free', null)] }],
      }],
    };
    const askedEvents: string[][] = [];
    const askedSlots: string[][] = [];
    const reader = {
      ...makeReader([]),
      readSeasons: () => Promise.resolve([season]),
      readSlotEvents: (ids: readonly string[]) => { askedEvents.push([...ids]); return Promise.resolve([{ id: 'final', name: { name: 'Final', weekName: null }, status: SportEventStatus.DRAFT, autoReleaseOutcome: null }]); },
    };
    const list = await new SportLeaguePageService({
      documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => NOW, reader, webhooks: { isOn: () => false },
      // Four contests, one on both of the event's slots: counted once.
      eventContests: { findContestIdsOnSlots: async (ids) => { askedSlots.push([...ids]); return new Map([['semi', ['contest-1', 'contest-2']], ['last', ['contest-2', 'contest-3', 'contest-4']]]); } },
      findings: { countNeedingActionBySubject: async () => ({ bySeasonSlot: new Map([['semi', 1]]), bySportEvent: new Map([['final', 2]]) }) },
      logger: fakeLogger(),
    }).listSeasons('mlb');

    expect([askedEvents, askedSlots]).toEqual([[['final']], [['semi', 'last']]]);
    expect([...(list?.events.values() ?? [])]).toEqual([{ id: 'final', name: { name: 'Final', weekName: null }, status: SportEventStatus.DRAFT, autoReleaseOutcome: null, contestCount: 4, openFindingCount: 2 }]);
    expect(list?.openFindingsBySlot).toEqual(new Map([['semi', 1]]));
  });

  it('offers a listed slot its status moves only while an event plays it and its championship year takes changes, and says why its window cannot be set (#3409, #4053)', async () => {
    const slotOf = (id: string, over: Partial<SportLeagueSeasonCompetitionSlot>): SportLeagueSeasonCompetitionSlot => ({
      id, slotDefinitionId: `def-${id}`, key: id, slotKind: SlotKind.WEEK, weekNumber: null, name: null,
      startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, locksAt: null, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1,
      pairing: SlotPairing.FIXED, isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: true, placedByConfirmedGames: false, bracketSeatCount: 0, ...over,
    });
    const seasonOf = (id: string, slots: SportLeagueSeasonCompetitionSlot[]): SportLeagueSeasonDetail => ({
      id, sportLeagueId: 'mlb', name: id, championshipYear: 2026, startsAt: NOW, endsAt: NOW, isCurrent: true, readBySync: true, scheduleState: null, providerMappings: [],
      phases: [{
        id: 'p', phase: LeaguePhase.REGULAR, isSynced: true, status: SeasonCompetitionStatus.SCHEDULED,
        competitions: [{ id: 'c', sportLeagueCompetitionId: 'c', code: 'REGULAR', orderIndex: 1, status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null, championName: null, slots }],
      }],
    });
    const askedYears: string[][] = [];
    const list = expectDefined(await new SportLeaguePageService({
      ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => NOW, webhooks: { isOn: () => false },
      reader: {
        ...makeReader([]),
        readSeasons: () => Promise.resolve([
          seasonOf('open', [slotOf('played', { sportEventId: 'event' }), slotOf('free', {}), slotOf('over', { sportEventId: 'event', status: SeasonSlotStatus.COMPLETED }), slotOf('by-week', { placedByWindow: false })]),
          seasonOf('closed', [slotOf('last-year', { sportEventId: 'event' })]),
        ]),
        readSlotEvents: () => Promise.resolve([{ id: 'event', name: { name: 'Week', weekName: null }, status: SportEventStatus.SCHEDULED, autoReleaseOutcome: null }]),
        readYearClosedSeasonIds: (ids: readonly string[]) => { askedYears.push([...ids]); return Promise.resolve(new Set(['closed'])); },
      },
    }).listSeasons('mlb'));

    expect(askedYears).toEqual([['open', 'closed']]);
    expect(Object.fromEntries(list.slotStatusMoves)).toEqual({
      played: [SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED], free: [], over: [], 'by-week': [], 'last-year': [],
    });
    expect(Object.fromEntries(list.windowRefusals)).toEqual({
      played: null, free: null, over: 'SEASON_SLOT_WINDOW_LOCKED', 'by-week': 'SEASON_SLOT_TAKES_NO_WINDOW', 'last-year': 'CHAMPIONSHIP_YEAR_CLOSED',
    });
  });

  it('states which slots still need dates, how many each competition and Season has, latest Season first, and none for a Season the events sync no longer reads', async () => {
    const slotOf = (id: string, placedByWindow: boolean): SportLeagueSeasonCompetitionSlot => ({
      id, slotDefinitionId: `def-${id}`, key: id, slotKind: SlotKind.WEEK, weekNumber: null, name: null,
      startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null, locksAt: null, status: SeasonSlotStatus.SCHEDULED, statusSetAt: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1,
      pairing: SlotPairing.FIXED, isTestData: false, label: null, window: null, sportEventId: null, placedByWindow, placedByConfirmedGames: false, bracketSeatCount: 0,
    });
    const seasonOf = (year: number, readBySync: boolean, bowls: SportLeagueSeasonCompetitionSlot[], cfp: SportLeagueSeasonCompetitionSlot[]): SportLeagueSeasonDetail => ({
      id: `s${String(year)}`, sportLeagueId: 'mlb', name: String(year), championshipYear: year, startsAt: new Date(Date.UTC(year, 2, 1)), endsAt: new Date(Date.UTC(year, 10, 1)), isCurrent: false, readBySync, scheduleState: null, providerMappings: [],
      phases: [{
        id: `p${String(year)}`, phase: LeaguePhase.POSTSEASON, isSynced: true, status: SeasonCompetitionStatus.SCHEDULED,
        competitions: [['BOWLS', bowls] as const, ['CFP', cfp] as const].map(([code, slots], orderIndex) => ({ id: `${code}-${String(year)}`, sportLeagueCompetitionId: code, code, orderIndex, status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null, championName: null, slots })),
      }],
    });
    const list = expectDefined(await new SportLeaguePageService({
      ...noSeasonListCounts(), documentScopes: { downloadsOf: () => Promise.resolve(new Map()) }, now: () => NOW, webhooks: { isOn: () => false },
      reader: {
        ...makeReader([]),
        readSeasons: () => Promise.resolve([
          seasonOf(2025, false, [slotOf('old', true)], []),
          seasonOf(2026, true, [slotOf('rose', true), slotOf('by-code', false)], [slotOf('semi', true), slotOf('final', true)]),
          seasonOf(2027, true, [slotOf('sugar', false)], []),
          seasonOf(2028, true, [], [slotOf('next', true)]),
        ]),
      },
    }).listSeasons('mlb'));

    expect(list.datesNeeded).toEqual({
      slotIds: new Set(['next', 'rose', 'semi', 'final']),
      countByCompetition: new Map([['CFP-2028', 1], ['BOWLS-2026', 1], ['CFP-2026', 2]]),
      seasons: [
        { sportLeagueSeasonId: 's2028', name: '2028', slotsNeedingDates: 1 },
        { sportLeagueSeasonId: 's2026', name: '2026', slotsNeedingDates: 3 },
      ],
    });
  });

  it('answers null for every read of a sport league that does not exist', async () => {
    const missing = service(null);

    await expect(missing.listSyncs('nope')).resolves.toBeNull();
    await expect(missing.listEvents('nope')).resolves.toBeNull();
    await expect(missing.listParticipants('nope')).resolves.toBeNull();
    await expect(missing.getStructure('nope')).resolves.toBeNull();
    await expect(missing.listSeasons('nope')).resolves.toBeNull();
    await expect(missing.getEventOverview('nope')).resolves.toBeNull();
  });

  it('reads the syncs, events and structure of a sport league that exists', async () => {
    const found = service([]);

    await expect(found.listSyncs('mlb')).resolves.toMatchObject({ provider: { name: 'BALLDONTLIE', providerLeagueId: 'provider-league-1' }, syncs: [{ kind: ProviderSyncKind.EVENTS }, { kind: ProviderSyncKind.FIELD }, { kind: ProviderSyncKind.SCORES }] });
    await expect(found.listEvents('mlb')).resolves.toHaveLength(1);
    await expect(found.getStructure('mlb')).resolves.toEqual({ phases: [] });
    await expect(found.listSeasons('mlb')).resolves.toEqual({ seasons: [], events: new Map(), openFindingsBySlot: new Map(), slotStatusMoves: new Map(), windowRefusals: new Map(), datesNeeded: { slotIds: new Set(), countByCompetition: new Map(), seasons: [] } });
    await expect(found.getEventOverview('e1')).resolves.toMatchObject({ syncs: [{ kind: ProviderSyncKind.FIELD }, { kind: ProviderSyncKind.SCORES }] });
  });
});

/** A reader that knows every sport league when `participants` is a list, and none when it is null. */
function makeReader(participants: SportLeaguePageParticipant[] | null): SportLeaguePageReads {
  const exists = participants !== null;
  return {
    readSyncFacts: () => Promise.resolve(exists ? { league: league(), latestRuns: [], syncsRoster: false, readsBoxScores: false } : null),
    readEventFacts: () => Promise.resolve(exists ? eventFacts() : null),
    readParticipants: () => Promise.resolve(participants),
    readStructure: () => Promise.resolve(exists ? [] : null),
    readPositions: () => Promise.resolve(exists ? [] : null),
    readConferences: () => Promise.resolve(exists ? [] : null),
    readEventPageFacts: () => Promise.resolve(exists ? eventPageFacts() : null),
    readEventPlayerField: () => Promise.resolve(exists ? [] : null),
    readSeasons: () => Promise.resolve(exists ? [] : null),
    readSlotEvents: () => Promise.resolve([]),
    readYearClosedSeasonIds: () => Promise.resolve(new Set()),
  };
}

/** A Season list's counts with nothing to count: no contests, no findings (#3409). */
function noSeasonListCounts() {
  return {
    eventContests: { findContestIdsOnSlots: async () => new Map<string, readonly string[]>() },
    findings: { countNeedingActionBySubject: async () => ({ bySeasonSlot: new Map<string, number>(), bySportEvent: new Map<string, number>() }) },
    logger: fakeLogger(),
  };
}
