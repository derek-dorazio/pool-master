/**
 * The League page reader (#1865) over a Prisma double: how it shapes each grouped read's rows
 * into the page's facts. The statements themselves, and their count, are proved against
 * Postgres in sport-league-page.integration.ts and root-admin-route-query-scaling.integration.ts.
 */
import { expect } from '@jest/globals';
import {
  AutoReleaseCheckOutcome,
  LeaguePhase,
  SeriesFormat,
  SlotKind,
  SlotPairing,
  MatchFormat,
  PeriodUnit,
  SlotProviderMatchType,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  ProviderSyncStart,
  ReleaseCheckKey,
  Sport,
  SportEventStatus,
  ProviderSeasonType } from '@poolmaster/shared/domain';
import { PrismaSportLeaguePageReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-page-reader';
import { asAppClient } from '../../support/prisma-double';
import { selectedMappingRow, syncedBy, syncProviderRowsOf } from '../../support/selected-mapping';

const NOW = new Date('2027-04-15T12:00:00.000Z');
const at = (iso: string) => new Date(iso);

const SYNCED_TO_BALLDONTLIE = selectedMappingRow({ provider: { id: 'provider-bdl', code: 'BALLDONTLIE', name: 'BALLDONTLIE', isEnabled: true, syncStart: 'SCHEDULED' }, league: { id: 'provider-league-pga', code: 'pga', name: 'PGA TOUR', statCorrectionHours: 120 } });
/** The mapping as the page reads it: with how its provider's syncs start and its expected gaps between loads. */
const PAGE_MAPPING = {
  ...SYNCED_TO_BALLDONTLIE,
  providerLeague: {
    ...SYNCED_TO_BALLDONTLIE.providerLeague,
    provider: { ...SYNCED_TO_BALLDONTLIE.providerLeague.provider, syncStart: ProviderSyncStart.SCHEDULED, namesOurKeys: false, isEnabled: true, webhooksEnabled: false },
    syncExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 }],
  },
};
const LEAGUE_ROW = {
  id: 'tour', isActive: true, syncProviders: syncProviderRowsOf(PAGE_MAPPING), autoReleaseDaysBeforeStart: 7, sport: { sport: Sport.GOLF },
  platformTierProfile: { sources: [{ basis: 'ODDS' }, { basis: 'SEED' }] },
};

function runRow(kind: ProviderSyncKind, overrides: Record<string, unknown> = {}) {
  return { id: `run-${kind}`, kind, status: ProviderSyncRunStatus.COMPLETED, createdAt: NOW, startedAt: NOW, outcomeCode: null, errorMessage: null, changedCount: null, ...overrides };
}

function prismaDouble(options: { league?: unknown } = {}) {
  return {
    sportLeague: { findUnique: jest.fn().mockResolvedValue(options.league === undefined ? LEAGUE_ROW : options.league) },
    providerSyncRun: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
    sportEvent: { findMany: jest.fn().mockResolvedValue([]) },
    sportEventParticipant: { groupBy: jest.fn().mockResolvedValue([]) },
    sportLeagueParticipant: { findMany: jest.fn().mockResolvedValue([]) },
    sportLeagueParticipantProviderMapping: { findMany: jest.fn().mockResolvedValue([]) },
    sportLeagueSeasonTeamRosterPlayer: { findMany: jest.fn().mockResolvedValue([]) },
    sportLeaguePositionProviderMapping: { findFirst: jest.fn().mockResolvedValue(null) },
    contestConfigTemplate: { findFirst: jest.fn().mockResolvedValue(null) },
    sportLeaguePhase: { findMany: jest.fn().mockResolvedValue([]) },
    sportLeagueCompetition: { findMany: jest.fn().mockResolvedValue([]) },
    sportLeagueCompetitionSlot: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

describe('PrismaSportLeaguePageReader.readSyncFacts', () => {
  it('answers null for a league that does not exist', async () => {
    const prisma = prismaDouble({ league: null });

    await expect(new PrismaSportLeaguePageReader(asAppClient(prisma)).readSyncFacts('missing')).resolves.toBeNull();
  });

  it('reads no runs when no run names the league, and keeps the league with its sport', async () => {
    const prisma = prismaDouble();
    prisma.providerSyncRun.groupBy.mockResolvedValue([{ kind: ProviderSyncKind.FIELD, _max: { createdAt: null } }]);

    const facts = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readSyncFacts('tour');

    const mapping = {
      id: 'mapping-provider-league-pga', providerLeagueId: 'provider-league-pga', providerLeagueCode: 'pga', providerLeagueName: 'PGA TOUR',
      providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE', providerRowId: 'provider-bdl', providerIsEnabled: true, providerHasPlayerStats: false, providerLeagueListsPlayers: true, providerSyncStart: 'SCHEDULED', providerLeagueStatCorrectionHours: 120,
      syncProvider: { providerId: 'provider-bdl', providerLeagueId: 'provider-league-pga', name: 'BALLDONTLIE', startsOnLoad: false, namesOurKeys: false, loadExpectations: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 30 }] },
      syncProviderSwitch: { code: 'BALLDONTLIE', isEnabled: true, webhooksEnabled: false },
    };
    expect(facts).toEqual({ league: { id: 'tour', sport: Sport.GOLF, isActive: true, autoReleaseDaysBeforeStart: 7, tierSources: ['ODDS', 'SEED'], syncProviders: syncedBy(mapping) },
      latestRuns: [], syncsRoster: false, readsBoxScores: false });
    expect(prisma.providerSyncRun.findMany).not.toHaveBeenCalled();
  });

  it('reads the league\'s own runs, keeps one run per kind, and shows a changed count for a completed run only', async () => {
    const prisma = prismaDouble();
    prisma.providerSyncRun.groupBy.mockResolvedValue([
      { kind: ProviderSyncKind.EVENTS, _max: { createdAt: NOW } },
      { kind: ProviderSyncKind.FIELD, _max: { createdAt: NOW } },
    ]);
    prisma.providerSyncRun.findMany.mockResolvedValue([
      runRow(ProviderSyncKind.EVENTS, { changedCount: 5 }),
      runRow(ProviderSyncKind.EVENTS, { id: 'run-EVENTS-twin' }),
      runRow(ProviderSyncKind.FIELD, { status: ProviderSyncRunStatus.FAILED, changedCount: 2 }),
    ]);

    const facts = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readSyncFacts('tour');

    expect(prisma.providerSyncRun.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { sportLeagueId: 'tour' } }));
    expect(facts?.latestRuns).toEqual([
      expect.objectContaining({ id: 'run-EVENTS', outcomeCode: null, errorMessage: null, changedCount: 5 }),
      expect.objectContaining({ id: 'run-FIELD', changedCount: null }),
    ]);
  });

  it('reads a run\'s outcome code and error as stored, for the web to word', async () => {
    const prisma = prismaDouble();
    prisma.providerSyncRun.groupBy.mockResolvedValue([{ kind: ProviderSyncKind.EVENTS, _max: { createdAt: NOW } }]);
    prisma.providerSyncRun.findMany.mockResolvedValue([runRow(ProviderSyncKind.EVENTS, { status: ProviderSyncRunStatus.FAILED, outcomeCode: ProviderSyncRunOutcomeCode.INTERRUPTED })]);

    const facts = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readSyncFacts('tour');

    expect(facts?.latestRuns).toEqual([expect.objectContaining({ outcomeCode: ProviderSyncRunOutcomeCode.INTERRUPTED, errorMessage: null })]);
  });
});

describe('PrismaSportLeaguePageReader.readEventFacts', () => {
  it('answers null for a league that does not exist', async () => {
    const prisma = prismaDouble({ league: null });

    await expect(new PrismaSportLeaguePageReader(asAppClient(prisma)).readEventFacts('missing')).resolves.toBeNull();
  });

  it('reads no field or runs for a league with no events', async () => {
    const prisma = prismaDouble();

    const facts = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readEventFacts('tour');

    expect(facts).toMatchObject({ events: [] });
    expect(prisma.sportEventParticipant.groupBy).not.toHaveBeenCalled();
  });

  it('gives each event its stored release check, field size and latest run of each kind', async () => {
    const prisma = prismaDouble();
    const event = {
      id: 'e1', name: 'Opener', startDate: NOW, endDate: null, status: SportEventStatus.DRAFT, slots: [], releasedAt: null,
      autoReleaseCheckedAt: NOW, autoReleaseOutcome: AutoReleaseCheckOutcome.HELD, autoReleaseFailedChecks: [ReleaseCheckKey.TIERS_ASSIGNED],
      // A league no provider syncs, and no id at a provider naming our keys.
      sportLeagueSeason: { sportLeagueId: 'tour', sportLeague: { syncProviders: [] } }, _count: { providerMappings: 0, matches: 0 },
    };
    prisma.sportEvent.findMany.mockImplementation(async (args: { where: { status?: unknown } }) => (args.where.status === undefined
      ? [event, { ...event, id: 'e2', autoReleaseCheckedAt: null, autoReleaseOutcome: null, autoReleaseFailedChecks: [] }]
      : []));
    prisma.sportEventParticipant.groupBy.mockResolvedValue([{ sportEventId: 'e1', _count: { _all: 26 } }]);
    prisma.providerSyncRun.groupBy.mockResolvedValue([
      { sportEventId: 'e1', kind: ProviderSyncKind.FIELD, _max: { createdAt: NOW } },
      { sportEventId: null, kind: ProviderSyncKind.FIELD, _max: { createdAt: NOW } },
      { sportEventId: 'e2', kind: ProviderSyncKind.FIELD, _max: { createdAt: null } },
    ]);
    prisma.providerSyncRun.findMany.mockResolvedValue([
      { ...runRow(ProviderSyncKind.FIELD), sportEventId: 'e1' },
      { ...runRow(ProviderSyncKind.SCORES), sportEventId: 'e1' },
      { ...runRow(ProviderSyncKind.SCORES), sportEventId: null },
    ]);

    const facts = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readEventFacts('tour');

    expect(facts?.events.map((row) => row.lastReleaseCheck)).toEqual([
      { checkedAt: NOW, outcome: AutoReleaseCheckOutcome.HELD, failedChecks: [ReleaseCheckKey.TIERS_ASSIGNED] },
      null,
    ]);
    expect(facts?.fieldSizes.get('e1')).toBe(26);
    expect(facts?.latestRunsByEvent.get('e1')?.map((run) => run.kind)).toEqual([ProviderSyncKind.FIELD, ProviderSyncKind.SCORES]);
    expect(facts?.latestRunsByEvent.has('e2')).toBe(false);
  });
});

describe('PrismaSportLeaguePageReader.readParticipants', () => {
  it('answers null for a league that does not exist', async () => {
    const prisma = prismaDouble({ league: null });

    await expect(new PrismaSportLeaguePageReader(asAppClient(prisma)).readParticipants('missing')).resolves.toBeNull();
  });

  it('names a player\'s team, position and rating on the current Season\'s roster with the slot it is as of, and none for one not on it', async () => {
    const prisma = prismaDouble();
    prisma.sportLeagueParticipant.findMany.mockResolvedValue([{ id: 'p1', name: 'Alpha' }, { id: 'p2', name: 'Beta' }, { id: 'p3', name: 'Gamma' }]);
    prisma.sportLeagueSeasonTeamRosterPlayer.findMany.mockResolvedValue([
      {
        participantId: 'p1', lastSeenAt: NOW, rating: 18.5, seasonTeam: { participantId: 't1', team: { name: 'Kansas City Chiefs' } }, position: { code: 'QB' },
        ratingAsOf: { id: 'slot-5', label: null, definition: { name: null, slotKind: SlotKind.WEEK, weekNumber: 5 } },
      },
      { participantId: 'p3', lastSeenAt: NOW, rating: null, seasonTeam: { participantId: 't1', team: { name: 'Kansas City Chiefs' } }, position: { code: 'TE' }, ratingAsOf: null },
    ]);

    const rows = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readParticipants('tour');

    expect(rows?.map((row) => [row.participant.id, row.roster])).toEqual([
      ['p1', {
        teamId: 't1', teamName: 'Kansas City Chiefs', positionCode: 'QB', lastSeenAt: NOW, rating: 18.5,
        ratingAsOf: { seasonSlotId: 'slot-5', name: null, slotKind: SlotKind.WEEK, weekNumber: 5 },
      }],
      ['p2', null],
      ['p3', { teamId: 't1', teamName: 'Kansas City Chiefs', positionCode: 'TE', lastSeenAt: NOW, rating: null, ratingAsOf: null }],
    ]);
  });

  it('names each participant\'s latest made mapping, and none for one with no mapping', async () => {
    const prisma = prismaDouble();
    prisma.sportLeagueParticipant.findMany.mockResolvedValue([{ id: 'p1', name: 'Alpha' }, { id: 'p2', name: 'Beta' }]);
    prisma.sportLeagueParticipantProviderMapping.findMany.mockResolvedValue([
      { participantId: 'p1', externalId: 'newer', lastSeenAt: NOW, mappedAt: NOW },
      { participantId: 'p1', externalId: 'older', lastSeenAt: null, mappedAt: at('2027-01-01T00:00:00.000Z') },
    ]);

    const rows = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readParticipants('tour');

    expect(rows?.map((row) => [row.participant.id, row.mapping])).toEqual([
      ['p1', { externalId: 'newer', lastSeenAt: NOW }],
      ['p2', null],
    ]);
  });
});

describe('PrismaSportLeaguePageReader.readStructure', () => {
  it('answers null for a league that does not exist', async () => {
    const prisma = prismaDouble({ league: null });

    await expect(new PrismaSportLeaguePageReader(asAppClient(prisma)).readStructure('missing')).resolves.toBeNull();
  });

  it('puts each slot under its own competition and each competition under its phase, with its provider mappings named by provider and provider league, and a competition with no slots none', async () => {
    const prisma = prismaDouble();
    prisma.sportLeaguePhase.findMany.mockResolvedValue([
      { id: 'regular', phase: LeaguePhase.REGULAR, isSynced: true },
      { id: 'preseason', phase: LeaguePhase.PRESEASON, isSynced: false },
    ]);
    prisma.sportLeagueCompetition.findMany.mockResolvedValue([
      { id: 'c-regular', sportLeaguePhaseId: 'regular', code: 'REGULAR', orderIndex: 1 },
      { id: 'c-preseason', sportLeaguePhaseId: 'preseason', code: 'PRESEASON', orderIndex: 1 },
    ]);
    const slot = {
      id: 'week-1', sportLeagueCompetitionId: 'c-regular', key: 'WEEK_1', slotKind: SlotKind.WEEK, weekNumber: 1, name: null, awardsTrophy: false, squaresEligible: true,
      seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED,
      matchFormat: MatchFormat.HEAD_TO_HEAD, canEndTied: true, periodUnit: PeriodUnit.HALF, periodCount: 2,
      providerMappings: [{
        id: 'm1', matchType: SlotProviderMatchType.SEASON_PLACE, providerValue: null, providerSeasonType: ProviderSeasonType.REGULAR_SEASON, providerPlace: 1,
        sportLeagueProviderMapping: { providerLeague: { code: 'nfl', name: 'NFL', provider: { id: 'bdl', name: 'BALLDONTLIE' } } },
      }],
    };
    prisma.sportLeagueCompetitionSlot.findMany.mockResolvedValue([slot]);

    const phases = await new PrismaSportLeaguePageReader(asAppClient(prisma)).readStructure('tour');

    expect(phases).toEqual([
      {
        id: 'regular', phase: LeaguePhase.REGULAR, isSynced: true,
        competitions: [{ id: 'c-regular', code: 'REGULAR', orderIndex: 1, slots: [{
          id: 'week-1', key: 'WEEK_1', slotKind: SlotKind.WEEK, weekNumber: 1, name: null, awardsTrophy: false, squaresEligible: true,
          seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED,
          matchFormat: MatchFormat.HEAD_TO_HEAD, canEndTied: true, periodUnit: PeriodUnit.HALF, periodCount: 2,
          providerMappings: [{
            id: 'm1', matchType: SlotProviderMatchType.SEASON_PLACE, providerValue: null, providerSeasonPlace: { seasonType: ProviderSeasonType.REGULAR_SEASON, place: 1 },
            providerId: 'bdl', providerName: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerLeagueName: 'NFL',
          }],
        }] }],
      },
      { id: 'preseason', phase: LeaguePhase.PRESEASON, isSynced: false, competitions: [{ id: 'c-preseason', code: 'PRESEASON', orderIndex: 1, slots: [] }] },
    ]);
  });
});
