/**
 * The setup checks read (#3303): it gathers the facts `sportLeagueSetupChecksOf` judges, the
 * Seasons before switch-on under the events provider's own ids and the open findings after it,
 * reading only what the league's state needs.
 */
import { expect, jest } from '@jest/globals';
import {
  ACTION_NEEDED_SYNC_FINDING_SEVERITIES,
  ProviderSyncFindingKind,
  ProviderSyncKind,
  isSetupCheckFindingKind,
  SportLeagueSetupCheckKey,
  SportLeagueSetupCheckState,
  type SportLeagueSeasonDetail,
} from '@poolmaster/shared/domain';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import type { WholeSportLeague } from '../../support/sport-league-reads';
import { SportLeagueSetupChecksService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-setup-checks';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import type { ProviderSyncFindingRepository } from '@poolmaster/shared/db';
import { syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

const NOW = new Date('2027-03-01T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const EVENTS = buildProviderMapping();
const OTHER = buildProviderMapping();

function season(mappingIds: string[], endsInDays: number): SportLeagueSeasonDetail {
  return {
    id: `season-${endsInDays}`, sportLeagueId: 'league', name: 'Season', championshipYear: 2027, startsAt: new Date(NOW.getTime() - 100 * DAY), endsAt: new Date(NOW.getTime() + endsInDays * DAY),
    isCurrent: true, readBySync: true, scheduleState: null, phases: [],
    providerMappings: mappingIds.map((sportLeagueProviderMappingId) => ({ id: `m-${sportLeagueProviderMappingId}`, sportLeagueProviderMappingId, providerId: 'p', providerName: 'P', providerLeagueId: 'pl', providerLeagueCode: 'pl', providerSeasonId: '2027' })),
  };
}

function harness(league: WholeSportLeague | null, seasons: SportLeagueSeasonDetail[] | null = []) {
  const readSeasons = jest.fn(async () => seasons);
  const findOpenOfLeagueKinds = jest.fn<ProviderSyncFindingRepository['findOpenOfLeagueKinds']>(async () => [{ kind: ProviderSyncFindingKind.SEASON_MISSING, kindDefinition: syncFindingKindDefinitions.definitionOf(ProviderSyncFindingKind.SEASON_MISSING), count: 2, firstFindingId: 'finding-1', firstSeasonSlotId: null, firstSeenAt: new Date('2027-01-01T00:00:00Z') }]);
  const service = new SportLeagueSetupChecksService({
    kindDefinitions: syncFindingKindDefinitions,
    sportLeagues: { findSyncProvidersOf: async () => league },
    seasons: { readSeasons },
    findings: { findOpenOfLeagueKinds },
    schedule: { getConfig: async () => ({ nextSeasonLeadDays: 60 }) as IngestionScheduleConfig },
    now: () => NOW,
  });
  return { service, readSeasons, findOpenOfLeagueKinds };
}

const stateOf = (checks: Awaited<ReturnType<SportLeagueSetupChecksService['listSetupChecks']>>, key: SportLeagueSetupCheckKey) => checks?.find((check) => check.key === key)?.state;

describe('SportLeagueSetupChecksService.listSetupChecks', () => {
  it('answers null for a league that does not exist', async () => {
    expect(await harness(null).service.listSetupChecks('missing')).toBeNull();
  });

  it('before switch-on reads the Seasons, not the findings, and judges a Season by the events provider\'s id for it, not another mapping\'s', async () => {
    const league = buildSportLeague({ isActive: false, syncProviders: [{ syncKind: ProviderSyncKind.EVENTS, mapping: EVENTS }] });
    const knownByOther = harness(league, [season([OTHER.id], 200)]);
    const knownByEvents = harness(league, [season([EVENTS.id], 200)]);

    const [other, events] = [await knownByOther.service.listSetupChecks(league.id), await knownByEvents.service.listSetupChecks(league.id)];

    expect([stateOf(other, SportLeagueSetupCheckKey.SEASON_KNOWN), stateOf(events, SportLeagueSetupCheckKey.SEASON_KNOWN)]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupCheckState.PASSED]);
    expect(knownByEvents.findOpenOfLeagueKinds).not.toHaveBeenCalled();
  });

  it('before switch-on with no events provider leaves the Seasons unmapped and the Season check unjudged, and a Seasons read of null as no Seasons', async () => {
    const league = buildSportLeague({ isActive: false, syncProviders: [] });

    const checks = await harness(league, null).service.listSetupChecks(league.id);

    expect([stateOf(checks, SportLeagueSetupCheckKey.SYNC_PROVIDERS), stateOf(checks, SportLeagueSetupCheckKey.SEASON_KNOWN), stateOf(checks, SportLeagueSetupCheckKey.NEXT_SEASON)])
      .toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupCheckState.NOT_CHECKED, SportLeagueSetupCheckState.PASSED]);
  });

  it('once switched on reads the open findings of every check\'s kinds, not the Seasons, and fails the check that holds them', async () => {
    const league = buildSportLeague({ isActive: true, syncProviders: [{ syncKind: ProviderSyncKind.EVENTS, mapping: EVENTS }] });
    const { service, readSeasons, findOpenOfLeagueKinds } = harness(league);

    const checks = await service.listSetupChecks(league.id);

    expect(findOpenOfLeagueKinds).toHaveBeenCalledWith(league.id, syncFindingKindDefinitions.allDefinitions().filter(isSetupCheckFindingKind).map((definition) => definition.code), ACTION_NEEDED_SYNC_FINDING_SEVERITIES);
    expect(readSeasons).not.toHaveBeenCalled();
    expect(checks?.find((check) => check.key === SportLeagueSetupCheckKey.SEASON_KNOWN)).toMatchObject({ state: SportLeagueSetupCheckState.FAILING, findingId: 'finding-1', failingCount: 2 });
  });
});
