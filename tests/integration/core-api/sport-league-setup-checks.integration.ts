/**
 * A sport league's setup checks (#3303) against real Postgres, over HTTP: before switch-on each
 * judged by its one function, the same for a fed league and a pushed one; after it, each the open
 * findings of its home kinds, and nothing else. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  ACTION_NEEDED_SYNC_FINDING_SEVERITIES,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  isSetupCheckFindingKind,
  Sport,
  SportLeagueSetupAction,
  SportLeagueSetupCheckKey,
  SportLeagueSetupCheckState,
} from '@poolmaster/shared/domain';
import { zErrorEnvelope, zSportLeagueSetupCheckListResponse } from '@poolmaster/contract/sdk/schemas';
import { cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { undatedSyncedSlotIdIn } from '../../support/test-slots';
import { syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

const providerLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await getPrisma().providerLeague.deleteMany({ where: { id: { in: providerLeagueIds } } });
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

async function golfLeague(): Promise<string> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `Setup Tour ${randomUUID().slice(0, 8)}`, isActive: false },
    select: { id: true },
  });
  return league.id;
}

/** A league of the PoolMaster push provider, written directly as test set-up. */
async function pushProviderLeagueCode(): Promise<string> {
  const prisma = getPrisma();
  const code = `setup-${randomUUID().slice(0, 12)}`;
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER } });
  const league = await prisma.providerLeague.create({
    data: {
      provider: { connect: { id: provider.id } }, code, name: `Setup ${code}`, sport: { connect: { sport: Sport.GOLF } },
      webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
    },
  });
  providerLeagueIds.push(league.id);
  return code;
}

/** This year's and next year's Seasons, mapped to the provider's ids for them. */
const YEARS = [new Date().getUTCFullYear(), new Date().getUTCFullYear() + 1];

async function checksOf(sportLeagueId: string) {
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  const response = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${sportLeagueId}/setup-checks`, headers: rootAdmin.headers });
  expect(response.statusCode).toBe(200);
  return zSportLeagueSetupCheckListResponse.parse(response.json()).checks;
}

const stateOf = (checks: Awaited<ReturnType<typeof checksOf>>) => checks.map((check) => [check.key, check.state, check.action]);

async function finding(sportLeagueId: string, kind: ProviderSyncFindingKind, extra: { status?: ProviderSyncFindingStatus; severity?: ProviderSyncFindingSeverity; seasonSlotId?: string; firstSeenAt?: Date } = {}) {
  const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const at = extra.firstSeenAt ?? new Date();
  // A failed sync names the sync that failed, as the table's check says.
  const syncKind = kind === ProviderSyncFindingKind.SYNC_FAILED ? ProviderSyncKind.EVENTS : null;
  return getPrisma().providerSyncFinding.create({
    data: {
      kind, severity: extra.severity ?? ProviderSyncFindingSeverity.ERROR, sportLeagueId, providerId: provider.id, status: extra.status ?? ProviderSyncFindingStatus.OPEN,
      seasonSlotId: extra.seasonSlotId ?? null, syncKind, firstSeenAt: at, lastSeenAt: at, statusChangedAt: at,
    },
    select: { id: true, firstSeenAt: true },
  });
}

/** A slot the sync keeps with no dates yet, whose definition the league's provider places by date window. */
async function windowPlacedUndatedSlot(sportLeagueId: string, seasonId: string, sportLeagueProviderMappingId: string): Promise<string> {
  const slotId = await undatedSyncedSlotIdIn(getPrisma(), sportLeagueId, seasonId);
  const { sportLeagueCompetitionSlotId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId }, select: { sportLeagueCompetitionSlotId: true } });
  await getPrisma().sportLeagueCompetitionSlotProviderMapping.create({
    data: { sportLeagueId, sportLeagueCompetitionSlotId, sportLeagueProviderMappingId, matchType: 'DATE_WINDOW', providerValue: null },
  });
  return slotId;
}

describe('GET /api/v1/sport-leagues/{sportLeagueId}/setup-checks', () => {
  it('answers 404 SPORT_LEAGUE_NOT_FOUND for a league that does not exist', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const response = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${randomUUID()}/setup-checks`, headers: rootAdmin.headers });

    expect([response.statusCode, zErrorEnvelope.parse(response.json()).error.code]).toEqual([404, 'SPORT_LEAGUE_NOT_FOUND']);
  });

  it('refuses a caller who is not a root admin with 403', async () => {
    const member = await createTestUser();
    const response = await getApp().inject({ method: 'GET', url: `/api/v1/sport-leagues/${await golfLeague()}/setup-checks`, headers: member.headers });

    expect(response.statusCode).toBe(403);
  });

  it('judges a league before switch-on the same whether its provider is a licensed feed or the push provider of loaded documents', async () => {
    const fed = await golfLeague();
    await syncSeasonsTo(getPrisma(), fed, await syncLeagueTo(getPrisma(), fed, 'pga'), YEARS);
    const pushed = await golfLeague();
    await syncSeasonsTo(getPrisma(), pushed, await syncLeagueTo(getPrisma(), pushed, await pushProviderLeagueCode(), ProviderCode.POOLMASTER), YEARS);

    const fedChecks = stateOf(await checksOf(fed));

    expect(fedChecks).toEqual([
      [SportLeagueSetupCheckKey.SWITCHED_ON, SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.SWITCH_ON],
      [SportLeagueSetupCheckKey.SYNC_PROVIDERS, SportLeagueSetupCheckState.PASSED, null],
      [SportLeagueSetupCheckKey.SEASON_KNOWN, SportLeagueSetupCheckState.PASSED, null],
      [SportLeagueSetupCheckKey.SLOTS_MATCHED, SportLeagueSetupCheckState.NOT_CHECKED, null],
      [SportLeagueSetupCheckKey.SLOTS_DATED, SportLeagueSetupCheckState.PASSED, null],
      [SportLeagueSetupCheckKey.NEXT_SEASON, SportLeagueSetupCheckState.PASSED, null],
    ]);
    expect(stateOf(await checksOf(pushed))).toEqual(fedChecks);
  });

  it('fails the providers check with no events provider, and the slots dated check on a slot the sync keeps with no dates, naming that slot', async () => {
    const noProvider = await golfLeague();
    const synced = await golfLeague();
    const mappingId = await syncLeagueTo(getPrisma(), synced, 'pga');
    const [seasonId] = await syncSeasonsTo(getPrisma(), synced, mappingId, YEARS);
    const slotId = await windowPlacedUndatedSlot(synced, seasonId, mappingId);

    const [none, dated] = [await checksOf(noProvider), await checksOf(synced)];

    expect(none.find((check) => check.key === SportLeagueSetupCheckKey.SYNC_PROVIDERS)).toMatchObject({ state: SportLeagueSetupCheckState.FAILING, action: SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER, actionTargetId: noProvider });
    expect(dated.find((check) => check.key === SportLeagueSetupCheckKey.SLOTS_DATED)).toMatchObject({ state: SportLeagueSetupCheckState.FAILING, action: SportLeagueSetupAction.SET_SLOT_DATES, actionTargetId: slotId });
  });

  it('is, once the league is switched on, each check\'s open findings: their count and the earliest seen, leaving closed findings, information only ones and kinds no check holds', async () => {
    const league = await golfLeague();
    await syncLeagueTo(getPrisma(), league, 'pga');
    await getPrisma().sportLeague.update({ where: { id: league }, data: { isActive: true } });
    const earliest = await finding(league, ProviderSyncFindingKind.SEASON_MISSING, { firstSeenAt: new Date(Date.now() - 60_000) });
    await finding(league, ProviderSyncFindingKind.SYNC_FAILED);
    await finding(league, ProviderSyncFindingKind.PROVIDER_RATE_LIMITED);
    await finding(league, ProviderSyncFindingKind.NEXT_SEASON_MISSING, { status: ProviderSyncFindingStatus.RESOLVED });
    // Information only: it needs no action, so it fails no check, as it counts in no Issues number.
    await finding(league, ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, { severity: ProviderSyncFindingSeverity.INFO });

    const checks = await checksOf(league);

    expect(checks.map((check) => [check.key, check.state, check.failingCount])).toEqual([
      [SportLeagueSetupCheckKey.SWITCHED_ON, SportLeagueSetupCheckState.PASSED, 0],
      [SportLeagueSetupCheckKey.SYNC_PROVIDERS, SportLeagueSetupCheckState.FAILING, 1],
      [SportLeagueSetupCheckKey.SEASON_KNOWN, SportLeagueSetupCheckState.FAILING, 1],
      [SportLeagueSetupCheckKey.SLOTS_MATCHED, SportLeagueSetupCheckState.PASSED, 0],
      [SportLeagueSetupCheckKey.SLOTS_DATED, SportLeagueSetupCheckState.PASSED, 0],
      [SportLeagueSetupCheckKey.NEXT_SEASON, SportLeagueSetupCheckState.PASSED, 0],
    ]);
    expect(checks.find((check) => check.key === SportLeagueSetupCheckKey.SEASON_KNOWN)?.findingId).toBe(earliest.id);
  });
});

describe('PrismaProviderSyncFindingRepository.findOpenOfLeagueKinds', () => {
  const repository = () => integrationOwners().ingestion.providerSyncFindings;

  it('[leaves-others] answers per asked kind the open count and the earliest seen with its slot, leaving other leagues, other kinds, other severities and closed findings', async () => {
    const league = await golfLeague();
    const other = await golfLeague();
    const [seasonId] = await syncSeasonsTo(getPrisma(), league, await syncLeagueTo(getPrisma(), league, 'pga'), YEARS);
    const slotId = await undatedSyncedSlotIdIn(getPrisma(), league, seasonId);
    const first = await finding(league, ProviderSyncFindingKind.SLOT_DATES_NEEDED, { seasonSlotId: slotId, firstSeenAt: new Date(Date.now() - 60_000) });
    await finding(league, ProviderSyncFindingKind.SEASON_MISSING, { status: ProviderSyncFindingStatus.WAIVED });
    await finding(league, ProviderSyncFindingKind.PROVIDER_RATE_LIMITED);
    await finding(league, ProviderSyncFindingKind.NEXT_SEASON_MISSING, { severity: ProviderSyncFindingSeverity.INFO });
    await finding(other, ProviderSyncFindingKind.SYNC_FAILED);

    expect(await repository().findOpenOfLeagueKinds(league, syncFindingKindDefinitions.allDefinitions().filter(isSetupCheckFindingKind).map((definition) => definition.code), ACTION_NEEDED_SYNC_FINDING_SEVERITIES)).toEqual([
      { kind: ProviderSyncFindingKind.SLOT_DATES_NEEDED, kindDefinition: syncFindingKindDefinitions.definitionOf(ProviderSyncFindingKind.SLOT_DATES_NEEDED), count: 1, firstFindingId: first.id, firstSeasonSlotId: slotId, firstSeenAt: first.firstSeenAt },
    ]);
    expect(await repository().findOpenOfLeagueKinds(league, [], ACTION_NEEDED_SYNC_FINDING_SEVERITIES)).toEqual([]);
  });
});
