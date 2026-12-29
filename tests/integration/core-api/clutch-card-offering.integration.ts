/**
 * Which sport leagues offer the Clutch Card (#2030) against real Postgres: the reader joins each
 * league's scoring, rating and player tier profiles to its selected provider's player stats flag,
 * and only a league with all four offers player picks. No mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, ProviderCode, ProviderSyncKind, ProviderWebhookEventSet, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { contestOnEvents, createContestRow } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { syncLeagueTo } from '../../support/league-sync';
import { rowLocksOver } from '../../support/lock-code';
import { createSlottedEvent } from '../../support/slotted-events';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { recordStatements } from '../statement-log';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { errorDetailsOf } from '@poolmaster/contract/error-details';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { STRANDED_CLUTCH_CARDS_NAMED } from '@poolmaster/shared/domain';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

let providerHadPlayerStats = false;

beforeAll(async () => {
  await setupIntegrationTests();
  const provider = await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } });
  providerHadPlayerStats = provider.hasPlayerStats;
});
afterAll(async () => {
  // The provider row is seeded by migration and shared by every suite: put its flag back.
  await getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: providerHadPlayerStats } });
  await cleanupTestData();
  // The provider leagues the roster cases made, once the test leagues mapped to them are gone.
  await getPrisma().providerLeague.deleteMany({ where: { code: { startsWith: UNLISTED_CODE_PREFIX } } });
  await teardownIntegrationTests();
});

/** The code every provider league the roster cases make starts with, so the suite removes its own. */
const UNLISTED_CODE_PREFIX = 'clutch-card-unlisted-';
beforeEach(() => cleanupTestData());

const setProviderPlayerStats = (hasPlayerStats: boolean) =>
  getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats } });

/** A football league of the test's own, synced to the NFL feed unless `synced` is false, naming the profiles asked for (a rating profile unless `rating` is false). */
async function league(input: { synced?: boolean; scoring: boolean; rating?: boolean; playerTiers: boolean }): Promise<string> {
  const prisma = getPrisma();
  const row = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Offering ${randomUUID().slice(0, 8)}` });
  if (input.synced !== false) await syncLeagueTo(prisma, row.id, 'nfl');
  const scoring = await prisma.platformScoringProfile.findUniqueOrThrow({ where: { code: 'REDZONE' }, select: { id: true } });
  const rating = await prisma.platformRatingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } });
  const stars = await prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { id: true } });
  await prisma.sportLeague.update({
    where: { id: row.id },
    data: {
      platformScoringProfileId: input.scoring ? scoring.id : null,
      platformRatingProfileId: input.rating === false ? null : rating.id,
      playerPlatformTierProfileId: input.playerTiers ? stars.id : null,
    },
  });
  return row.id;
}

/**
 * Points a league's roster sync at a football provider league of the test's own that lists no
 * players (#3878), as a provider league with no roster read is; `off` turns the roster sync off.
 * The league is the PoolMaster provider's, so no suite listing BALLDONTLIE's seeded leagues sees it.
 */
async function rosterFromLeagueListingNoPlayers(sportLeagueId: string, { off = false } = {}): Promise<void> {
  const prisma = getPrisma();
  if (off) {
    await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId, syncKind: ProviderSyncKind.ROSTER } });
    return;
  }
  const provider = await prisma.provider.findFirstOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.FOOTBALL }, select: { id: true } });
  const unlisted = await prisma.providerLeague.create({
    data: {
      providerId: provider.id, sportId: sport.id, code: `${UNLISTED_CODE_PREFIX}${randomUUID().slice(0, 8)}`, name: 'Lists no players', webhookEventSet: ProviderWebhookEventSet.NONE,
      quietAfterMinutes: 90, typicalGameMinutes: 180, statCorrectionHours: 72, playoffSeeds: 'NOT_SENT', listsPlayers: false,
    },
    select: { id: true },
  });
  const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: unlisted.id }, select: { id: true } });
  await prisma.sportLeagueSyncProvider.update({ where: { sportLeagueId_syncKind: { sportLeagueId, syncKind: ProviderSyncKind.ROSTER } }, data: { sportLeagueProviderMappingId: mapping.id } });
}

/** The reader as the app builds it, its row locks joining the unit of work the test opens. */
const reader = () => integrationAdapters().clutchCardOfferings;

/** A new event of the sport league, a week ahead, and a fantasy league of its own to hold a contest on it. */
async function eventAndLeague(sportLeagueId: string): Promise<{ sportEventId: string; leagueId: string }> {
  const prisma = getPrisma();
  const event = await createSlottedEvent(prisma, {
    ...await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId }),
    name: `Week ${randomUUID().slice(0, 8)}`,
    status: SportEventStatus.SCHEDULED,
    isTestData: true,
    slots: [{ startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) }],
  });
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `CC${suffix.toUpperCase()}`, name: `Clutch ${suffix}` } });
  return { sportEventId: event.id, leagueId: league.id };
}

/** A contest of `contestType` in `status` on a new event of the sport league. */
async function contestOn(sportLeagueId: string, contestType: ContestType, status: ContestStatus): Promise<{ id: string; name: string }> {
  const prisma = getPrisma();
  const { sportEventId, leagueId } = await eventAndLeague(sportLeagueId);
  const contest = await createContestRow(prisma, new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), {
    leagueId, sportEventIds: [sportEventId], name: `${contestType} ${status} ${randomUUID().slice(0, 8)}`, status, contestType,
  });
  return { id: contest.id, name: contest.name };
}

describe('which sport leagues offer the Clutch Card (#2030)', () => {
  it('offers the Clutch Card only on a league synced to a provider sending player stats that names a scoring, a rating and a player tier profile', async () => {
    await setProviderPlayerStats(true);
    const offering = await league({ scoring: true, playerTiers: true });
    const noPlayerTiers = await league({ scoring: true, playerTiers: false });
    const noScoring = await league({ scoring: false, playerTiers: true });
    const noRating = await league({ scoring: true, rating: false, playerTiers: true });
    const unsynced = await league({ synced: false, scoring: true, playerTiers: true });

    const offered = await reader().findOfferingLeagueIds([offering, noPlayerTiers, noScoring, noRating, unsynced, offering]);

    expect([...offered]).toEqual([offering]);
  });

  it('offers it on no league while the provider sends no player stats', async () => {
    await setProviderPlayerStats(false);
    const ready = await league({ scoring: true, playerTiers: true });

    expect(await reader().findOfferingLeagueIds([ready])).toEqual(new Set());
  });

  it('answers an offering league with the scoring profile it names, which a new Clutch Card copies, and a league that does not offer it with null (#2027)', async () => {
    await setProviderPlayerStats(true);
    const offering = await league({ scoring: true, playerTiers: true });
    const noPlayerTiers = await league({ scoring: true, playerTiers: false });
    const scoring = await getPrisma().platformScoringProfile.findUniqueOrThrow({ where: { code: 'REDZONE' }, select: { id: true } });

    expect(await asWriteRoute(() => reader().holdOfferedScoringProfileId(offering))).toBe(scoring.id);
    expect(await asWriteRoute(() => reader().holdOfferedScoringProfileId(noPlayerTiers))).toBeNull();
  });

  it('offers it on no league whose roster sync reads a provider league that lists no players, or that syncs no roster, and answers it null to a Clutch Card being created, which create then refuses (#3878)', async () => {
    await setProviderPlayerStats(true);
    const unlisted = await league({ scoring: true, playerTiers: true });
    await rosterFromLeagueListingNoPlayers(unlisted);
    const noRoster = await league({ scoring: true, playerTiers: true });
    await rosterFromLeagueListingNoPlayers(noRoster, { off: true });
    const offering = await league({ scoring: true, playerTiers: true });

    expect([...await reader().findOfferingLeagueIds([unlisted, noRoster, offering])]).toEqual([offering]);
    expect(await asWriteRoute(() => reader().holdOfferedScoringProfileId(unlisted))).toBeNull();
    expect(await asWriteRoute(() => reader().holdOfferedScoringProfileId(noRoster))).toBeNull();
  });

  it('reads nothing for no league and answers an empty set', async () => {
    expect(await reader().findOfferingLeagueIds([])).toEqual(new Set());
  });
});

describe('what each owner answers of the Clutch Card (#3994)', () => {
  it('PrismaClutchCardLeagueRepository.findLeagues answers the leagues named with their profiles and the provider leagues their syncs read, in one statement, and findIdsReadingStatsFrom only leagues whose box scores sync reads the provider', async () => {
    const [synced, unsynced] = [await league({ scoring: true, playerTiers: true }), await league({ synced: false, scoring: false, rating: false, playerTiers: false })];
    const { clutchCardLeagues } = integrationAdapters();
    const provider = await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
    const nfl = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'nfl', providerId: provider.id }, select: { id: true } });

    const { result, statements } = await recordStatements(() => clutchCardLeagues.findLeagues([synced, unsynced, synced]));

    expect(statements).toHaveLength(1);
    expect(result).toHaveLength(2);
    expect(result.find((row) => row.id === unsynced)).toMatchObject({ platformScoringProfileId: null, platformRatingProfileId: null, playerPlatformTierProfileId: null, syncs: [] });
    expect(result.find((row) => row.id === synced)?.syncs).toEqual(expect.arrayContaining([
      { syncKind: ProviderSyncKind.ROSTER, providerLeagueId: nfl.id }, { syncKind: ProviderSyncKind.BOX_SCORES, providerLeagueId: nfl.id },
    ]));
    await expect(clutchCardLeagues.findLeagues([])).resolves.toEqual([]);
    const reading = await clutchCardLeagues.findIdsReadingStatsFrom(provider.id);
    expect([reading.includes(synced), reading.includes(unsynced)]).toEqual([true, false]);
  });

  it('PrismaPlayerPickContestReader.countUnfinishedBySeason counts each league\'s unfinished player-pick contests by Season, leaving out a Season with none and a league not named', async () => {
    const [mine, other] = [await league({ scoring: true, playerTiers: true }), await league({ scoring: true, playerTiers: true })];
    const open = await contestOn(mine, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    await contestOn(mine, ContestType.CLUTCH_CARD, ContestStatus.COMPLETED);
    await contestOn(other, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    const { sportLeagueSeasonId } = await getPrisma().contest.findUniqueOrThrow({ where: { id: open.id }, select: { sportLeagueSeasonId: true } });
    const { playerPickContests } = integrationOwners().contests;

    await expect(playerPickContests.countUnfinishedBySeason([mine])).resolves.toEqual(new Map([[sportLeagueSeasonId, 1]]));
    await expect(playerPickContests.countUnfinishedBySeason([])).resolves.toEqual(new Map());
    await expect(playerPickContests.findUnfinished([])).resolves.toEqual({ contests: [], total: 0 });
  });
});

describe('a running Clutch Card and an edit of its league\'s profiles (#3520)', () => {
  it('lists the league\'s player-pick contests not yet finished, by name with its sport league, and leaves out finished ones, other contest types and other leagues\' contests', async () => {
    const own = await league({ scoring: true, playerTiers: true });
    const other = await league({ scoring: true, playerTiers: true });
    const draft = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.DRAFT);
    const live = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.ACTIVE);
    await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.COMPLETED);
    await contestOn(own, ContestType.PICK_EM, ContestStatus.OPEN);
    await contestOn(other, ContestType.CLUTCH_CARD, ContestStatus.OPEN);

    const unfinished = await asWriteRoute(() => reader().holdUnfinishedPlayerPickContests(own));

    const name = (await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: own }, select: { name: true } })).name;
    expect(unfinished).toEqual({
      contests: [draft, live].sort((a, b) => a.name.localeCompare(b.name)).map((contest) => ({ ...contest, sportLeagueId: own, sportLeagueName: name })),
      total: 2,
    });
  });

  it('names only the first STRANDED_CLUTCH_CARDS_NAMED unfinished contests, by name, and counts every one (#3557)', async () => {
    const own = await league({ scoring: true, playerTiers: true });
    const made = [];
    for (let index = 0; index <= STRANDED_CLUTCH_CARDS_NAMED; index += 1) made.push(await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.OPEN));

    const unfinished = await reader().findUnfinishedPlayerPickContests([own]);

    expect(unfinished.total).toBe(STRANDED_CLUTCH_CARDS_NAMED + 1);
    expect(unfinished.contests.map((contest) => contest.name)).toEqual(made.map((contest) => contest.name).sort().slice(0, STRANDED_CLUTCH_CARDS_NAMED));
  });

  it('refuses through the API (409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING, the Clutch Card in its details) clearing the rating profile of a league whose Clutch Card is not yet finished, and the profile stays', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const running = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    const rootAdmin = await createTestUser({ displayName: 'Clutch Card Profile Editor', isRootAdmin: true });
    const before = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: own }, select: { platformRatingProfileId: true } });

    const response = await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${own}`, headers: rootAdmin.headers, payload: { platformRatingProfileId: null } });

    const { error } = zErrorEnvelope.parse(response.json());
    expect([response.statusCode, error.code]).toEqual([409, 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING']);
    expect(errorDetailsOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', error)).toEqual({ strandedClutchCards: [expect.objectContaining({ contestId: running.id, name: running.name, sportLeagueId: own })], strandedClutchCardTotal: 1 });
    expect(await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: own }, select: { platformRatingProfileId: true } })).toEqual(before);
  });

  it('makes a profile edit wait for a Clutch Card being created, then count it once it is in', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const { sportEventId, leagueId } = await eventAndLeague(own);
    // The create's own read, holding the league as it does, in a transaction still open.
    const create = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${own}::uuid FOR SHARE`;
    });
    const pid = await create.ready;

    const edit = asWriteRoute(() => reader().holdUnfinishedPlayerPickContests(own));
    await waitUntilBlockedBy(getPrisma(), pid);
    await create.release(async (tx) => tx.contest.create({
      data: { leagueId, name: 'Created meanwhile', contestType: ContestType.CLUTCH_CARD, status: ContestStatus.DRAFT, ...(await contestOnEvents(getPrisma(), [sportEventId])) },
      select: { id: true },
    }));

    expect((await edit).contests.map((contest) => contest.name)).toEqual(['Created meanwhile']);
  });

  // A feed's write of a participant's own facts locks that participant's row, not its league's
  // (#3285): the league's row is the Clutch Card create's and the profile edit's alone.
  it('lets a Clutch Card being created read its league while a feed\'s write holds one of the league\'s participants, without waiting on it (#3285)', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const player = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: own, name: 'Held Player', participantType: 'INDIVIDUAL' }, select: { id: true } });
    // The field sync's write step, holding the participant's row as it does and renaming it, in a transaction still open.
    const feedWrite = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "sport_league_participants" WHERE id = ${player.id}::uuid FOR NO KEY UPDATE`;
      await tx.sportLeagueParticipant.update({ where: { id: player.id }, data: { name: 'Renamed Player' } });
    });
    await feedWrite.ready;

    try {
      await expect(asWriteRoute(() => reader().holdOfferedScoringProfileId(own))).resolves.not.toBeNull();
    } finally {
      await feedWrite.release();
    }
  });

  it('makes a Clutch Card being created wait for an edit that clears a profile, then read the league as the edit left it', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    // The edit, holding the league as it does and clearing its rating profile, in a transaction still open.
    const edit = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${own}::uuid FOR NO KEY UPDATE`;
      await tx.sportLeague.update({ where: { id: own }, data: { platformRatingProfileId: null } });
    });
    const pid = await edit.ready;

    const create = asWriteRoute(() => reader().holdOfferedScoringProfileId(own));
    await waitUntilBlockedBy(getPrisma(), pid);
    await edit.release();

    expect(await create).toBeNull();
  });
});

describe('a running Clutch Card and its box scores provider\'s player stats (#3536)', () => {
  const balldontlieId = async () => (await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } })).id;

  it('answers each sport league whose box scores sync reads the provider, with how many player-pick contests it has not finished, and leaves out a league syncing from none', async () => {
    await setProviderPlayerStats(true);
    const reading = await league({ scoring: true, playerTiers: true });
    const unsynced = await league({ synced: false, scoring: true, playerTiers: true });
    await contestOn(reading, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    await contestOn(reading, ContestType.CLUTCH_CARD, ContestStatus.COMPLETED);
    await contestOn(unsynced, ContestType.CLUTCH_CARD, ContestStatus.OPEN);

    const leagues = await asWriteRoute(async () => reader().holdLeaguesReadingStatsFrom(await balldontlieId()));

    const own = leagues.find((each) => each.id === reading);
    expect(own).toMatchObject({ unfinishedCount: 1 });
    expect(own?.syncProviders).toEqual(expect.arrayContaining([
      { syncKind: ProviderSyncKind.ROSTER, mapping: { providerHasPlayerStats: true, providerLeagueListsPlayers: true } },
      { syncKind: ProviderSyncKind.BOX_SCORES, mapping: { providerHasPlayerStats: true, providerLeagueListsPlayers: true } },
    ]));
    expect(leagues.map((each) => each.id)).not.toContain(unsynced);
    expect(leagues.map((each) => each.id)).toEqual([...leagues.map((each) => each.id)].sort());
  });

  it('refuses through the API (409 PROVIDER_CLUTCH_CARD_RUNNING, the Clutch Card and its league in its details) turning off the player stats of a provider a running Clutch Card reads, and the flag stays on', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const running = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    const rootAdmin = await createTestUser({ displayName: 'Provider Stats Editor', isRootAdmin: true });

    const response = await getApp().inject({ method: 'PATCH', url: `/api/v1/ingestion/provider-settings/${await balldontlieId()}`, headers: rootAdmin.headers, payload: { hasPlayerStats: false } });

    const { error } = zErrorEnvelope.parse(response.json());
    expect([response.statusCode, error.code]).toEqual([409, 'PROVIDER_CLUTCH_CARD_RUNNING']);
    expect(error.message).toContain(running.name);
    expect(errorDetailsOf('PROVIDER_CLUTCH_CARD_RUNNING', error)).toEqual({ strandedClutchCards: [expect.objectContaining({ contestId: running.id, name: running.name, sportLeagueId: own })], strandedClutchCardTotal: 1 });
    expect(await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } })).toEqual({ hasPlayerStats: true });
  });

  it('refuses through the API (409 PROVIDER_SWITCH_NOT_READY, its blocker and Clutch Card in its details) turning a league\'s box scores sync off while its Clutch Card runs, and the sync stays', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const running = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    const rootAdmin = await createTestUser({ displayName: 'Box Scores Switcher', isRootAdmin: true });

    const response = await getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${own}/sync-providers`, headers: rootAdmin.headers, payload: { syncKinds: ['BOX_SCORES'], providerLeagueId: null } });

    const { error } = zErrorEnvelope.parse(response.json());
    expect([response.statusCode, error.code]).toEqual([409, 'PROVIDER_SWITCH_NOT_READY']);
    expect(errorDetailsOf('PROVIDER_SWITCH_NOT_READY', error)).toEqual({
      state: 'BLOCKED', blockers: ['CLUTCH_CARD_RUNNING'],
      strandedClutchCards: [expect.objectContaining({ contestId: running.id, name: running.name, sportLeagueId: own })], strandedClutchCardTotal: 1,
    });
    expect(await getPrisma().sportLeagueSyncProvider.count({ where: { sportLeagueId: own, syncKind: 'BOX_SCORES' } })).toBe(1);
  });

  it('makes turning a provider\'s player stats off wait for a Clutch Card being created on a league reading them, then count it once it is in', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const { sportEventId, leagueId } = await eventAndLeague(own);
    // The create's own read, holding the league as it does, in a transaction still open.
    const create = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${own}::uuid FOR SHARE`;
    });
    const pid = await create.ready;

    const providerId = await balldontlieId();
    const turnOff = asWriteRoute(() => reader().holdLeaguesReadingStatsFrom(providerId));
    await waitUntilBlockedBy(getPrisma(), pid);
    await create.release(async (tx) => tx.contest.create({
      data: { leagueId, name: 'Created meanwhile', contestType: ContestType.CLUTCH_CARD, status: ContestStatus.DRAFT, ...(await contestOnEvents(getPrisma(), [sportEventId])) },
      select: { id: true },
    }));

    expect((await turnOff).find((each) => each.id === own)?.unfinishedCount).toBe(1);
  });

  it('makes a box scores change wait for a provider\'s player stats being turned off, then read them as off', async () => {
    await setProviderPlayerStats(true);
    const providerId = await balldontlieId();
    const nfl = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'nfl', providerId }, select: { id: true } });
    // The turn-off, holding the provider as it does and clearing the flag, in a transaction still open.
    const turnOff = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "providers" WHERE id = ${providerId}::uuid FOR NO KEY UPDATE`;
      await tx.provider.update({ where: { id: providerId }, data: { hasPlayerStats: false } });
    });
    const pid = await turnOff.ready;

    const change = asWriteRoute(async () => {
      await reader().holdStatsProviderOf(nfl.id);
      return getAppPrisma().provider.findUniqueOrThrow({ where: { id: providerId }, select: { hasPlayerStats: true } });
    });
    await waitUntilBlockedBy(getPrisma(), pid);
    await turnOff.release();

    expect(await change).toEqual({ hasPlayerStats: false });
  });

  it('lets two box scores changes on different leagues reading the same provider run together: neither waits for the other', async () => {
    const providerId = await balldontlieId();
    const nfl = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'nfl', providerId }, select: { id: true } });
    // The first change, holding the provider as it does, in a transaction still open.
    const first = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT p.id FROM "providers" p JOIN "provider_leagues" pl ON pl.provider_id = p.id WHERE pl.id = ${nfl.id}::uuid FOR SHARE OF p`;
    });
    await first.ready;

    // The second takes the same hold while the first still has it, and finishes.
    await expect(asWriteRoute(() => reader().holdStatsProviderOf(nfl.id))).resolves.toBeUndefined();
    await first.release();
  });

  it('makes a box scores turn-off through the API wait for a Clutch Card being created, then refuse it (409 PROVIDER_SWITCH_NOT_READY, CLUTCH_CARD_RUNNING) and leave the sync', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    const { sportEventId, leagueId } = await eventAndLeague(own);
    const rootAdmin = await createTestUser({ displayName: 'Box Scores Switcher Waiting', isRootAdmin: true });
    // The create's own read, holding the league as it does, in a transaction still open.
    const create = holdTransaction(getAppPrisma(), async (tx) => {
      await tx.$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${own}::uuid FOR SHARE`;
    });
    const pid = await create.ready;

    const turnOff = getApp().inject({ method: 'PUT', url: `/api/v1/sport-leagues/${own}/sync-providers`, headers: rootAdmin.headers, payload: { syncKinds: ['BOX_SCORES'], providerLeagueId: null } });
    await waitUntilBlockedBy(getPrisma(), pid);
    await create.release(async (tx) => tx.contest.create({
      data: { leagueId, name: 'Created while the switch waited', contestType: ContestType.CLUTCH_CARD, status: ContestStatus.DRAFT, ...(await contestOnEvents(getPrisma(), [sportEventId])) },
      select: { id: true },
    }));

    const response = await turnOff;
    const { error } = zErrorEnvelope.parse(response.json());
    expect([response.statusCode, error.code]).toEqual([409, 'PROVIDER_SWITCH_NOT_READY']);
    expect(error.message).toContain('CLUTCH_CARD_RUNNING');
    expect(error.message).toContain('Created while the switch waited');
    expect(await getPrisma().sportLeagueSyncProvider.count({ where: { sportLeagueId: own, syncKind: 'BOX_SCORES' } })).toBe(1);
  });
});
