/**
 * One cutoff rule, two readers (#2015), against Postgres: the computed cutoff the API returns and
 * the lifecycle goes by (`cutoffTiming` of `contestCutoff`) and the SQL that leaves out drafts that
 * can never open (`neverOpeningDraft`, read by the league's current contests and the year close)
 * agree on every slot state a draft can cover. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { hasSportEventStarted, SeasonSlotStatus, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository, PrismaSportEventRepository } from '../../../packages/core-api/src/adapters';
import { neverOpeningDraft } from '../../../packages/core-api/src/adapters/never-opening-draft';
import { contestCutoff, cutoffTiming } from '../../../packages/core-api/src/modules/contests/entry-window';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { fixtureSeasonId } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { testSlotIdIn, undatedSyncedSlotIdIn } from '../../support/test-slots';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { refreshEventLockRows } from '../../support/lock-rows';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const NOW = new Date('2026-01-15T12:00:00.000Z');
const HOUR = 60 * 60_000;

interface DraftCase {
  name: string;
  /** The covered slot: synced unless `isTestData`, with its status and first game's start. */
  slot: { isTestData: boolean; status: SeasonSlotStatus; startsAt: Date | null };
  event: { status: SportEventStatus; startDate: Date };
  /** Whether the draft is past its cutoff: its slot's lock, from its posted start alone (#3010, #3078). */
  pastCutoff: boolean;
}

const UPCOMING_EVENT = { status: SportEventStatus.SCHEDULED, startDate: new Date(NOW.getTime() + 48 * HOUR) };
const CASES: DraftCase[] = [
  { name: 'a synced slot under way', slot: { isTestData: false, status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date(NOW.getTime() - HOUR) }, event: UPCOMING_EVENT, pastCutoff: true },
  { name: 'a synced slot complete', slot: { isTestData: false, status: SeasonSlotStatus.COMPLETED, startsAt: new Date(NOW.getTime() - 24 * HOUR) }, event: UPCOMING_EVENT, pastCutoff: true },
  { name: 'a synced slot scheduled in the past', slot: { isTestData: false, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() - HOUR) }, event: UPCOMING_EVENT, pastCutoff: true },
  { name: 'a synced slot the feed says is under way before its posted start', slot: { isTestData: false, status: SeasonSlotStatus.IN_PROGRESS, startsAt: new Date(NOW.getTime() + HOUR) }, event: UPCOMING_EVENT, pastCutoff: false },
  { name: 'a synced slot the feed says is complete before its posted start', slot: { isTestData: false, status: SeasonSlotStatus.COMPLETED, startsAt: new Date(NOW.getTime() + HOUR) }, event: UPCOMING_EVENT, pastCutoff: false },
  { name: 'a synced slot the feed says is under way with no posted start', slot: { isTestData: false, status: SeasonSlotStatus.IN_PROGRESS, startsAt: null }, event: UPCOMING_EVENT, pastCutoff: false },
  { name: 'a synced slot scheduled ahead', slot: { isTestData: false, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() + HOUR) }, event: UPCOMING_EVENT, pastCutoff: false },
  { name: 'a synced slot not scheduled yet', slot: { isTestData: false, status: SeasonSlotStatus.SCHEDULED, startsAt: null }, event: UPCOMING_EVENT, pastCutoff: false },
  { name: 'a synced slot cancelled', slot: { isTestData: false, status: SeasonSlotStatus.CANCELLED, startsAt: new Date(NOW.getTime() - HOUR) }, event: UPCOMING_EVENT, pastCutoff: false },
  { name: 'a synced slot ahead on a finished event', slot: { isTestData: false, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() + HOUR) }, event: { status: SportEventStatus.COMPLETED, startDate: new Date(NOW.getTime() - 48 * HOUR) }, pastCutoff: true },
  // A test slot locks from its own start the same way (#3078), never by its event's status.
  { name: 'a test slot past its start', slot: { isTestData: true, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() - HOUR) }, event: UPCOMING_EVENT, pastCutoff: true },
  { name: 'a test slot ahead on an event the feed calls under way', slot: { isTestData: true, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() + HOUR) }, event: { status: SportEventStatus.IN_PROGRESS, startDate: new Date(NOW.getTime() + HOUR) }, pastCutoff: false },
  { name: 'a test slot ahead', slot: { isTestData: true, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date(NOW.getTime() + HOUR) }, event: UPCOMING_EVENT, pastCutoff: false },
];

let rootAdminId: string | undefined;

/** A draft tiered contest covering one slot of its own event, in a sport league of its own. */
async function draftCovering(draft: DraftCase): Promise<{ contestId: string; leagueId: string }> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Cutoff League ${suffix}` },
  });
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2025);
  const event = await prisma.sportEvent.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, name: `Cutoff ${draft.name} ${suffix}`, ...draft.event } });
  // The slot as the case gives it: dated as the feed or the admin dated it, or not yet dated by the
  // feed, and moved by a root admin to the case's status.
  const { startsAt } = draft.slot;
  const seasonSlotId = startsAt === null
    ? await undatedSyncedSlotIdIn(prisma, sportLeague.id, sportLeagueSeasonId)
    : await testSlotIdIn(prisma, sportLeague.id, sportLeagueSeasonId, startsAt, new Date(startsAt.getTime() + 3 * HOUR), draft.slot.isTestData);
  await prisma.sportEventSlot.create({ data: { sportEventId: event.id, sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
  rootAdminId ??= (await createTestUser({ isRootAdmin: true })).user.id;
  await setSlotStatusByHand(prisma, [seasonSlotId], draft.slot.status, rootAdminId);
  // The lock follows the start, as the lock-time job the sync's write queues moves it; a slot with
  // no start has none, and a cancelled slot keeps its lock.
  await refreshEventLockRows(prisma, [event.id]);
  const league = await prisma.league.create({ data: { cupName: 'Cutoff Cup', leagueCode: `CUT${suffix.toUpperCase()}`, name: `Cutoff League ${suffix}` } });
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id, sportLeagueSeasonId, championshipYear: 2025, name: `Draft on ${draft.name}`, status: 'DRAFT', contestType: 'TIERED',
      seasonSlots: { create: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } },
    },
  });
  return { contestId: contest.id, leagueId: league.id };
}

describe('the computed cutoff and the never-opening draft SQL agree (#2015)', () => {
  it.each(CASES.map((draft) => [draft.name, draft] as const))('agree for a draft covering %s, past its cutoff only once its slot\'s lock has passed', async (_name, draft) => {
    const { contestId, leagueId } = await draftCovering(draft);
    const contest = await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(contestId);
    if (contest === null) throw new Error('The draft was not read back.');
    const [sportEventId] = contest.sportEventIds;
    const sportEvent = (await new PrismaSportEventRepository(getAppPrisma()).findContestEvents([sportEventId])).at(0);
    if (sportEvent === undefined) throw new Error('The draft\'s event was not read back.');

    const pastCutoff = hasSportEventStarted(cutoffTiming(contestCutoff(undefined, contest), sportEvent, []), NOW);
    const hiddenBySql = await getPrisma().contest.count({ where: { id: contestId, ...neverOpeningDraft(NOW, leagueId) } });

    expect(pastCutoff).toBe(draft.pastCutoff);
    expect(hiddenBySql === 1).toBe(draft.pastCutoff);
  });

  it('covers both answers, so the agreement is not one of every draft open or every draft closed', async () => {
    // One draft at a time: each seeds its lock in a unit of work of its own (#3080), and all at once
    // they would wait on each other for the test pool's connections.
    const answers: boolean[] = [];
    for (const draft of CASES) {
      const { contestId, leagueId } = await draftCovering(draft);
      answers.push((await getPrisma().contest.count({ where: { id: contestId, ...neverOpeningDraft(NOW, leagueId) } })) === 1);
    }

    expect(new Set(answers)).toEqual(new Set([true, false]));
  });
});
