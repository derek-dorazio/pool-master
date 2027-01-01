/**
 * What the sport league overview's reader (#1847, #3994) joins from the owners' answers, and what
 * the owners' reads do with rows the database's check constraints forbid, which a Postgres test
 * cannot write. The statements are proved against Postgres in sport-league-overview.integration.ts.
 */
import { expect } from '@jest/globals';
import { ProviderCode, ProviderSyncFindingSeverity, ProviderSyncKind, Sport, StartPrecision } from '@poolmaster/shared/domain';
import type { SportLeagueOverviewRow, SportLeagueSyncRows } from '@poolmaster/shared/db';
import { PrismaProviderSyncFindingRepository } from '../../../packages/core-api/src/adapters/prisma-provider-sync-finding-repository';
import { SportLeagueOverviewReader, type SportLeagueOverviewReaderDeps } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-overview-reader';
import { SportLeagueSyncReader } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-sync-reader';
import { buildProviderMapping } from '../../factories';
import { asAppClient, asOwnerClient } from '../../support/prisma-double';
import { fakeSportLeagueRepo } from '../../support/repo-fakes';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { buildOwners } from '../../../packages/core-api/src/composition/owners';
import { TEST_TUNING } from '../../support/system-config';
import { syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

const NOW = new Date('2027-04-15T12:00:00.000Z');
const SPAN = { start: new Date('2027-01-01T00:00:00.000Z'), end: new Date('2027-12-31T00:00:00.000Z') };

function leagueRow(id: string, over: Partial<SportLeagueOverviewRow> = {}): SportLeagueOverviewRow {
  return { id, name: id, timeZone: 'America/New_York', isActive: true, sport: Sport.GOLF, sportUrlSegment: 'golf', sportDisplayOrder: 5, currentSeasonSpan: null, syncs: [], ...over };
}

const syncing = (syncKind: ProviderSyncKind, providerLeagueId: string): SportLeagueSyncRows['syncs'][number] => ({ syncKind, mapping: { id: `mapping-${providerLeagueId}`, providerLeagueId } });

const notAsked = async (): Promise<never> => { throw new Error('The overview asks only for the mapped leagues'); };

function deps(over: Partial<SportLeagueOverviewReaderDeps> = {}): SportLeagueOverviewReaderDeps {
  const feed = buildProviderMapping({ id: 'mapping-pga', providerLeagueId: 'pga', providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE' });
  return {
    sportLeagues: { findOverviewRows: async () => [leagueRow('tour', { currentSeasonSpan: SPAN, syncs: [syncing(ProviderSyncKind.EVENTS, 'pga')] }), leagueRow('by-hand')], findIdsWithSyncRuns: async () => new Set(['tour']) },
    sportLeagueSyncs: new SportLeagueSyncReader({ sportLeagues: fakeSportLeagueRepo(), providers: { findMappedLeagues: async () => new Map([['pga', feed]]), findPacedLeagues: notAsked, findLeaguesToCall: notAsked, findProvidersOfLeagues: notAsked, findLeagueRef: notAsked } }),
    seasons: { findNextSlotStarts: jest.fn(async (_now: Date, _testSlotIds: readonly string[]) => []) },
    slotPlays: { findTestSlotsToStart: async () => ['test-slot'] },
    sportEvents: { countBySportLeagues: async (ids) => new Map(ids.map((id) => [id, 3])), findHeldDrafts: async () => [] },
    findings: { findFailedSyncs: async () => [], countOpenByLeagueAndSeverity: async () => [{ sportLeagueId: 'tour', severity: ProviderSyncFindingSeverity.ERROR, count: 2 }] },
    definitionMappings: { findLeaguesSyncingRoster: async () => new Set(['tour']) },
    templates: { findPlayerPickLeagueIds: async () => new Set(['by-hand']) },
    ...over,
  };
}

describe('SportLeagueOverviewReader.readFacts', () => {
  it("answers each league in the order read with its events provider, whether its roster and box score syncs run and its Season's span, and none of these for a league with no sync", async () => {
    const facts = await new SportLeagueOverviewReader(deps()).readFacts(NOW);

    expect(facts.leagues).toMatchObject([
      { id: 'tour', syncProviderCode: ProviderCode.BALLDONTLIE, syncProviderName: 'BALLDONTLIE', syncsRoster: true, readsBoxScores: false, syncProviders: [{ syncKind: ProviderSyncKind.EVENTS, mapping: { id: 'mapping-pga' } }] },
      { id: 'by-hand', syncProviderCode: null, syncProviderName: null, syncsRoster: false, readsBoxScores: true, syncProviders: [] },
    ]);
    expect(facts.currentSeasonSpans).toEqual(new Map([['tour', SPAN]]));
    expect(facts.leaguesWithSyncRuns).toEqual(new Set(['tour']));
    expect(facts.eventCounts).toEqual(new Map([['tour', 3], ['by-hand', 3]]));
    expect(facts.openFindings).toEqual([{ sportLeagueId: 'tour', severity: ProviderSyncFindingSeverity.ERROR, count: 2 }]);
  });

  it("answers as a league's next start the one due first in its time zone, the timed one when both are due at the same moment, and passes the test slots still to start on", async () => {
    const midnight = new Date('2027-04-20T04:00:00.000Z');
    const day = new Date('2027-04-20T00:00:00.000Z');
    const findNextSlotStarts = jest.fn(async (_now: Date, _testSlotIds: readonly string[]) => [
      // Due at the same moment: New York's midnight of the day.
      { sportLeagueId: 'tour', startsAt: midnight, startsAtPrecision: StartPrecision.DATE_TIME },
      { sportLeagueId: 'tour', startsAt: day, startsAtPrecision: StartPrecision.DATE },
      { sportLeagueId: 'by-hand', startsAt: day, startsAtPrecision: StartPrecision.DATE },
      // A league added after the leagues were read has no row to show a start on.
      { sportLeagueId: 'new', startsAt: day, startsAtPrecision: StartPrecision.DATE },
    ]);

    const facts = await new SportLeagueOverviewReader(deps({ seasons: { findNextSlotStarts } })).readFacts(NOW);

    expect(facts.nextEventStarts).toEqual(new Map([
      ['tour', { at: midnight, precision: StartPrecision.DATE_TIME }],
      ['by-hand', { at: day, precision: StartPrecision.DATE }],
    ]));
    expect(findNextSlotStarts).toHaveBeenCalledWith(NOW, ['test-slot']);
  });
});

describe('the overview\'s reads over rows the constraints forbid', () => {
  const findings = (rows: unknown[]) => new PrismaProviderSyncFindingRepository(asOwnerClient<'ingestion'>({ providerSyncFinding: { findMany: async () => rows } }), { jobQueue: { enqueueAll: notAsked }, eventNames: { namesOf: notAsked, findNamed: notAsked }, kindDefinitions: syncFindingKindDefinitions });

  it('refuses a Sync failed finding with no sync kind rather than showing it under no sync', async () => {
    await expect(findings([{ sportLeagueId: 'tour', syncKind: null, lastSeenAt: NOW, syncRun: null }]).findFailedSyncs())
      .rejects.toThrow('A SYNC_FAILED finding of sport league tour has no sync kind');
  });

  it('leaves out a held draft with no check time', async () => {
    const events = buildOwners(asAppClient({ sportEvent: { findMany: async () => [{ id: 'held', name: 'Held', sportLeagueId: 'tour', autoReleaseCheckedAt: null, autoReleaseFailedChecks: [] }] } }), { leagueMembershipCache: new LeagueMembershipCache(0, () => NOW), tuning: TEST_TUNING }).events.sportEvents;

    await expect(events.findHeldDrafts()).resolves.toEqual([]);
  });
});
