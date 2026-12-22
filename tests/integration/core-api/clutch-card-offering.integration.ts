/**
 * Which sport leagues offer the Clutch Card (#2030) against real Postgres: the reader joins each
 * league's scoring, rating and player tier profiles to its selected provider's player stats flag,
 * and only a league with all four offers player picks. No mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, ContestType, ProviderCode, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { contestOnEvents, createContestRow } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { syncLeagueTo } from '../../support/league-sync';
import { rowLocksOver } from '../../support/lock-code';
import { createSlottedEvent } from '../../support/slotted-events';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { holdTransaction, waitUntilBlockedBy } from '../contest-lock';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { asWriteRoute, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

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
  await teardownIntegrationTests();
});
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
  const contest = await createContestRow(prisma, new PrismaContestRepository(prisma, rowLocksOver(prisma)), {
    leagueId, sportEventIds: [sportEventId], name: `${contestType} ${status} ${randomUUID().slice(0, 8)}`, status, contestType,
  });
  return { id: contest.id, name: contest.name };
}

describe('PrismaClutchCardOfferingReader (#2030)', () => {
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

  it('reads nothing for no league and answers an empty set', async () => {
    expect(await reader().findOfferingLeagueIds([])).toEqual(new Set());
  });
});

describe('a running Clutch Card and an edit of its league\'s profiles (#3520)', () => {
  it('lists the league\'s player-pick contests not yet finished, by name, and leaves out finished ones, other contest types and other leagues\' contests', async () => {
    const own = await league({ scoring: true, playerTiers: true });
    const other = await league({ scoring: true, playerTiers: true });
    const draft = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.DRAFT);
    const live = await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.ACTIVE);
    await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.COMPLETED);
    await contestOn(own, ContestType.PICK_EM, ContestStatus.OPEN);
    await contestOn(other, ContestType.CLUTCH_CARD, ContestStatus.OPEN);

    const unfinished = await asWriteRoute(() => reader().holdUnfinishedPlayerPickContests(own));

    expect(unfinished).toEqual([draft, live].sort((a, b) => a.name.localeCompare(b.name)));
  });

  it('refuses through the API (409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING) clearing the rating profile of a league whose Clutch Card is not yet finished, and the profile stays', async () => {
    await setProviderPlayerStats(true);
    const own = await league({ scoring: true, playerTiers: true });
    await contestOn(own, ContestType.CLUTCH_CARD, ContestStatus.OPEN);
    const rootAdmin = await createTestUser({ displayName: 'Clutch Card Profile Editor', isRootAdmin: true });
    const before = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: own }, select: { platformRatingProfileId: true } });

    const response = await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${own}`, headers: rootAdmin.headers, payload: { platformRatingProfileId: null } });

    expect([response.statusCode, zErrorEnvelope.parse(response.json()).error.code]).toEqual([409, 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING']);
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

    expect((await edit).map((contest) => contest.name)).toEqual(['Created meanwhile']);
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
