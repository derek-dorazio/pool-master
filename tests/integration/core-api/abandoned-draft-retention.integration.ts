/**
 * #1195 — the nightly cleanup's abandoned-draft step against Postgres: a DRAFT contest whose last
 * covered Season slot started more than 90 days ago is deleted with its own setup rows (slot
 * links, configuration, scoring rules, prize definitions), in set-based deletes. Newer drafts,
 * drafts with no slot, and contests that were opened are kept, at any age. A draft ages by its own
 * covered slots, never its event's start (#2976).
 */
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestStatus, SeasonSlotStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { AbandonedDraftRetention } from '../../../packages/core-api/src/modules/contests/abandoned-draft-retention';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { holdContestLocks, waitUntilBlockedBy } from '../contest-lock';
import { expectSecondRunWritesNothing } from '../run-twice';
import { linkTestSlot, linkUndatedSyncedSlot } from '../../support/test-slots';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, seedEventWithField, seedLeagueWithTeams } from '../list-route-seeds';
import { contestOnEvents, fixtureTemplateId } from '../../support/contest-rows';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { templateRulesConfigurationId } from '../../support/rules-configuration';
import { moveEventStart } from '../../support/clock-passes';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * Every contest this suite seeds carries this name prefix, so its reads count only its own rows:
 * suites share one database, and a contest another suite left behind must not change a count here.
 */
const CONTEST_NAME_PREFIX = 'Retention ';

/** A contest of `status` in the league on the events, set up as the commissioner's form leaves one. */
async function seedContest(leagueId: string, status: ContestStatus, sportEventIds: readonly string[]) {
  return seedContestCovering(leagueId, status, await contestOnEvents(getPrisma(), sportEventIds));
}

/** A contest of `status` in the league covering exactly these Season slots of one Season. */
async function seedContestOnSlots(leagueId: string, status: ContestStatus, sportLeagueSeasonId: string, seasonSlotIds: readonly string[]) {
  const { championshipYear } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { championshipYear: true } });
  return seedContestCovering(leagueId, status, {
    sportLeagueSeasonId,
    championshipYear,
    seasonSlots: { create: seasonSlotIds.map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
  });
}

async function seedContestCovering(leagueId: string, status: ContestStatus, coverage: Awaited<ReturnType<typeof contestOnEvents>>) {
  const prisma = getPrisma();
  const { sportLeagueId } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: coverage.sportLeagueSeasonId }, select: { sportLeagueId: true } });
  const templateId = await fixtureTemplateId(prisma, { sportLeagueId, contestType: 'TIERED' });
  return prisma.contest.create({
    data: {
      leagueId,
      ...coverage,
      name: `${CONTEST_NAME_PREFIX}${status} ${randomUUID().slice(0, 8)}`,
      status,
      contestType: 'TIERED',
      configuration: {
        create: {
          templateId,
          scoringConfigurationId: await newScoringConfigurationId(prisma, { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } }),
          rulesConfigurationId: await templateRulesConfigurationId(prisma, templateId),
        },
      },
    },
    include: { configuration: { select: { id: true, scoringConfigurationId: true, rulesConfigurationId: true } } },
  });
}

async function eventStarted(daysAgo: number) {
  return (await seedEventWithField(0, { startsInDays: -daysAgo })).event;
}

/**
 * A season-long event whose first synced slot started `firstDaysAgo` days ago, with a second
 * synced slot of its own starting `secondInDays` days from now (negative: in the past), as the
 * sync leaves each slot's start its first game's. The event's own start is its first slot's.
 */
async function seasonLongEvent(firstDaysAgo: number, secondInDays: number | null) {
  const prisma = getPrisma();
  const event = await eventStarted(firstDaysAgo);
  const first = await linkTestSlot(prisma, event, false);
  // A second slot posted `secondInDays` ahead, or (null) one the sync has not dated yet.
  const second = secondInDays === null
    ? await linkUndatedSyncedSlot(prisma, event)
    : await linkTestSlot(prisma, { ...event, startDate: new Date(Date.now() + secondInDays * DAY) }, false);
  return { event, first, second };
}

function retention() {
  return new AbandonedDraftRetention(new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), fakeLogger());
}

async function remainingContestIds(): Promise<string[]> {
  const contests = await getPrisma().contest.findMany({
    where: { name: { startsWith: CONTEST_NAME_PREFIX } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return contests.map((contest) => contest.id);
}

describe('abandoned draft contest retention (#1195)', () => {
  it('deletes a draft whose only event started more than 90 days ago, with its event links, configuration, scoring rules, scoring configuration and prize definitions, and keeps the event', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const event = await eventStarted(91);
    const draft = await seedContest(league.id, ContestStatus.DRAFT, [event.id]);

    expect(await retention().purge(new Date())).toBe(1);

    const prisma = getPrisma();
    expect(await remainingContestIds()).toEqual([]);
    await expect(prisma.contestSeasonSlot.count({ where: { contestId: draft.id } })).resolves.toBe(0);
    await expect(prisma.contestConfiguration.count({ where: { contestId: draft.id } })).resolves.toBe(0);
    const { scoringConfigurationId, rulesConfigurationId } = expectDefined(draft.configuration, 'the draft configuration');
    // Its scoring and rules configurations go with it, so no settings are left pointing at nothing (#2018, #2120).
    await expect(prisma.contestScoringConfiguration.count({ where: { id: scoringConfigurationId } })).resolves.toBe(0);
    await expect(prisma.contestRulesConfiguration.count({ where: { id: rulesConfigurationId } })).resolves.toBe(0);
    await expect(prisma.sportEvent.count({ where: { id: event.id } })).resolves.toBe(1);
  });

  it('keeps a draft whose last event started 90 days ago or less, even when its earlier events are older', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const old = await eventStarted(120);
    const recent = await eventStarted(89);
    const kept = [
      await seedContest(league.id, ContestStatus.DRAFT, [recent.id]),
      await seedContest(league.id, ContestStatus.DRAFT, [old.id, recent.id]),
    ];
    const now = new Date();
    // An event that started exactly 90 days before the run is still inside the horizon.
    const onTheLine = await eventStarted(80);
    await moveEventStart(getPrisma(), onTheLine.id, new Date(now.getTime() - 90 * DAY));
    kept.push(await seedContest(league.id, ContestStatus.DRAFT, [onTheLine.id]));

    expect(await retention().purge(now)).toBe(0);

    expect(await remainingContestIds()).toEqual(kept.map((contest) => contest.id).sort());
  });

  it('keeps a draft on a slot that starts next week though its season-long event started 100 days ago, and one covering that slot with an old one (#2976)', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const { event, first, second } = await seasonLongEvent(100, 7);
    const kept = [
      await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [second]),
      await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [first, second]),
    ];

    expect(await retention().purge(new Date())).toBe(0);

    expect(await remainingContestIds()).toEqual(kept.map((contest) => contest.id).sort());
  });

  it('deletes a draft on a season-long event once every slot it covers started more than 90 days ago, and keeps one on its slot that started 10 days ago (#2976)', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const { event, first, second } = await seasonLongEvent(120, -10);
    const old = await linkTestSlot(getPrisma(), { ...event, startDate: new Date(Date.now() - 100 * DAY) }, false);
    const abandoned = await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [first, old]);
    const recent = await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [second]);

    expect(await retention().purge(new Date())).toBe(1);

    expect(await remainingContestIds()).toEqual([recent.id]);
    await expect(getPrisma().contestSeasonSlot.count({ where: { contestId: abandoned.id } })).resolves.toBe(0);
  });

  it('deletes a draft whose only slot was cancelled more than 90 days ago, since a slot called off can never open it', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const { event, first } = await seasonLongEvent(100, 7);
    // A root admin calls the slot off.
    await setSlotStatusByHand(getPrisma(), [first], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
    await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [first]);

    expect(await retention().purge(new Date())).toBe(1);

    expect(await remainingContestIds()).toEqual([]);
  });

  it('keeps a draft on a synced slot the sync has given no start yet, which has no date to age by, alone or beside a slot that started 100 days ago', async () => {
    const { league } = await seedLeagueWithTeams(0);
    // A slot's start is its first Game's, which the sync has not placed yet.
    const { event, first, second } = await seasonLongEvent(100, null);
    const kept = [
      await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [second]),
      await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [first, second]),
    ];

    expect(await retention().purge(new Date())).toBe(0);

    expect(await remainingContestIds()).toEqual(kept.map((contest) => contest.id).sort());
  });

  it('ages a draft on a test slot by its event\'s start, which the sync never schedules', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const prisma = getPrisma();
    const oldEvent = await eventStarted(100);
    const recentEvent = await eventStarted(10);
    // Each test slot's own start says the opposite of its event's, so only the event's start can decide.
    const oldSlot = await linkTestSlot(prisma, { ...oldEvent, startDate: new Date(Date.now() - 10 * DAY) });
    const recentSlot = await linkTestSlot(prisma, { ...recentEvent, startDate: new Date(Date.now() - 100 * DAY) });
    await seedContestOnSlots(league.id, ContestStatus.DRAFT, oldEvent.sportLeagueSeasonId, [oldSlot]);
    const kept = await seedContestOnSlots(league.id, ContestStatus.DRAFT, recentEvent.sportLeagueSeasonId, [recentSlot]);

    expect(await retention().purge(new Date())).toBe(1);

    expect(await remainingContestIds()).toEqual([kept.id]);
  });

  it('[run-twice] a second cleanup after it deleted the abandoned drafts deletes nothing more and writes nothing', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const { event, first, second } = await seasonLongEvent(100, 7);
    await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [first]);
    const kept = await seedContestOnSlots(league.id, ContestStatus.DRAFT, event.sportLeagueSeasonId, [second]);
    const now = new Date();

    expect(await retention().purge(now)).toBe(1);
    expect(await expectSecondRunWritesNothing(() => retention().purge(now))).toBe(0);

    expect(await remainingContestIds()).toEqual([kept.id]);
  });

  it('keeps a draft with no event, which has no start date to age by', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const draft = await seedContest(league.id, ContestStatus.DRAFT, []);

    expect(await retention().purge(new Date())).toBe(0);

    expect(await remainingContestIds()).toEqual([draft.id]);
  });

  it('keeps OPEN, ACTIVE and COMPLETED contests however long ago their events started', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const event = await eventStarted(400);
    const kept = [
      await seedContest(league.id, ContestStatus.OPEN, [event.id]),
      await seedContest(league.id, ContestStatus.ACTIVE, [event.id]),
      await seedContest(league.id, ContestStatus.COMPLETED, [event.id]),
    ];

    expect(await retention().purge(new Date())).toBe(0);

    expect(await remainingContestIds()).toEqual(kept.map((contest) => contest.id).sort());
    await expect(getPrisma().contestConfiguration.count({ where: { contestId: { in: kept.map((contest) => contest.id) } } })).resolves.toBe(3);
  });

  it('deletes abandoned drafts across leagues in bounded batches until a batch comes back short', async () => {
    const event = await eventStarted(100);
    const leagues = [(await seedLeagueWithTeams(0)).league, (await seedLeagueWithTeams(0)).league];
    for (let index = 0; index < 5; index += 1) {
      await seedContest(leagues[index % 2].id, ContestStatus.DRAFT, [event.id]);
    }
    const contests = new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const cutoff = new Date(Date.now() - 90 * DAY);

    const first = await contests.deleteAbandonedDraftsBatch(cutoff, 2);
    const second = await contests.deleteAbandonedDraftsBatch(cutoff, 2);
    const third = await contests.deleteAbandonedDraftsBatch(cutoff, 2);

    expect([first.length, second.length, third.length]).toEqual([2, 2, 1]);
    expect(new Set([...first, ...second, ...third].map((draft) => draft.leagueId))).toEqual(new Set(leagues.map((league) => league.id)));
    expect(await remainingContestIds()).toEqual([]);
  });

  it('keeps a draft the commissioner opens while the cleanup waits on its row lock', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const event = await eventStarted(100);
    const draft = await seedContest(league.id, ContestStatus.DRAFT, [event.id]);
    const prisma = getPrisma();

    const holder = holdContestLocks(prisma, [draft.id]);
    const holderPid = await holder.ready;
    const purged = retention().purge(new Date());
    await waitUntilBlockedBy(prisma, holderPid).finally(() =>
      holder.release((tx) => tx.contest.update({ where: { id: draft.id }, data: { status: ContestStatus.OPEN } })));

    expect(await purged).toBe(0);
    expect(await remainingContestIds()).toEqual([draft.id]);
    await expect(prisma.contestConfiguration.count({ where: { contestId: draft.id } })).resolves.toBe(1);
  });

  it('keeps a draft the commissioner gives an upcoming event while the cleanup waits on its row lock', async () => {
    const { league } = await seedLeagueWithTeams(0);
    const old = await eventStarted(100);
    const prisma = getPrisma();
    // The upcoming event is in the draft's own Season, as a contest's events must be (#2014), even
    // when next week falls in the next calendar year.
    const { championshipYear } = await contestOnEvents(prisma, [old.id]);
    const upcoming = (await seedEventWithField(0, { startsInDays: 7, championshipYear })).event;
    const draft = await seedContest(league.id, ContestStatus.DRAFT, [old.id]);

    const holder = holdContestLocks(prisma, [draft.id]);
    const holderPid = await holder.ready;
    const purged = retention().purge(new Date());
    // A write under the same lock moves the draft onto an upcoming event's slots: the old ones out, the new one's in.
    const upcomingSlots = await contestOnEvents(prisma, [upcoming.id]);
    await waitUntilBlockedBy(prisma, holderPid).finally(() =>
      holder.release(async (tx) => {
        await tx.contestSeasonSlot.deleteMany({ where: { contestId: draft.id } });
        await tx.contestSeasonSlot.createMany({ data: upcomingSlots.seasonSlots.create.map((slot) => ({ ...slot, contestId: draft.id, sportLeagueSeasonId: upcomingSlots.sportLeagueSeasonId })) });
      }));

    expect(await purged).toBe(0);
    expect(await remainingContestIds()).toEqual([draft.id]);
  });
});
