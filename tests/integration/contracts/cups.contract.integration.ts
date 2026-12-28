/**
 * The league cups' contract: the same cases against PrismaCupRepository and the in-memory fake the
 * cup and history service tests use (rules/testing-rules.md §2 *In-memory fakes*). Each Postgres
 * world has a sport league of its own, so its Seasons hold only the case's slots.
 */
import { randomUUID } from 'node:crypto';
import type { CupRepository } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, SeasonSlotStatus, Sport } from '@poolmaster/shared/domain';
import { PrismaCupRepository } from '../../../packages/core-api/src/adapters';
import { contestOnEvents } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { createSlottedEvent } from '../../support/slotted-events';
import { InMemoryCups, seasonCupDefinition } from '../../support/in-memory-cups';
import { STANDARD_PROFILE } from '../../support/points-profiles';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { asWriteRouteCalls, cleanupTestData, ensureSeasonCupDefinition, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedLeague } from './postgres-rows';
import { writeSquadFinishes } from '../../support/settled-standings';
import { rowLocksOver } from '../../support/lock-code';

const YEAR = 2026;

interface ContestSeed {
  championshipYear?: number;
  status?: ContestStatus;
  startDate: string;
  inOtherLeague?: boolean;
}

interface CupsWorld {
  cups: CupRepository;
  sportLeagueId: string;
  leagueId: string;
  otherLeagueId: string;
  /** The sport league's Season cup definition. */
  definitionId: string;
  contest(seed: ContestSeed): Promise<{ contestId: string; seasonSlotId: string }>;
  squad(): Promise<string>;
  finish(contestId: string, squadId: string, place: number): Promise<void>;
  /** The id of the sport league's Season of the year (made by its first contest). */
  seasonId(championshipYear: number): Promise<string>;
}

const sportLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await deleteTestSportLeagues(getPrisma(), sportLeagueIds);
  await teardownIntegrationTests();
});

async function postgresWorld(): Promise<CupsWorld> {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Cup Contract Tour ${randomUUID().slice(0, 8)}` },
    select: { id: true },
  });
  sportLeagueIds.push(sportLeague.id);
  const { leagueId, commissionerId } = await seedLeague('Cup Contract');
  const { leagueId: otherLeagueId } = await seedLeague('Cup Contract Other');
  return {
    cups: asWriteRouteCalls(new PrismaCupRepository(getAppPrisma(), rowLocksOver(getAppPrisma()))),
    sportLeagueId: sportLeague.id,
    leagueId,
    otherLeagueId,
    definitionId: await ensureSeasonCupDefinition(sportLeague.id, prisma),
    contest: async (seed) => {
      const status = seed.status ?? ContestStatus.COMPLETED;
      // On a synced slot of its Season, dated at the case's start, which dates the event.
      const event = await createSlottedEvent(prisma, {
        ...(await freshEventEdition(prisma, { championshipYear: seed.championshipYear ?? YEAR, sportLeagueId: sportLeague.id })),
        name: `Cup Contract Event ${randomUUID().slice(0, 6)}`,
        slots: [{ startsAt: new Date(seed.startDate) }],
      });
      const contest = await prisma.contest.create({
        data: {
          leagueId: seed.inOtherLeague ? otherLeagueId : leagueId,
          ...(await contestOnEvents(prisma, [event.id])),
          name: `Cup Contract Contest ${randomUUID().slice(0, 6)}`,
          status,
          contestType: ContestType.TIERED,
          endsAt: status === ContestStatus.COMPLETED ? new Date(new Date(seed.startDate).getTime() + 3 * 86_400_000) : null,
        },
        select: { id: true, seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
      });
      return { contestId: contest.id, seasonSlotId: contest.seasonSlots[0]?.sportLeagueSeasonCompetitionSlotId ?? '' };
    },
    squad: async () => (await prisma.squad.create({ data: { leagueId, name: `Cup Squad ${randomUUID().slice(0, 8)}`, createdBy: commissionerId }, select: { id: true } })).id,
    finish: async (contestId, squadId, place) => {
      const contest = await prisma.contest.findUniqueOrThrow({ where: { id: contestId }, select: { leagueId: true, championshipYear: true } });
      // Settlement writes a contest's finishes together, so the contest's earlier ones go with this one.
      const earlier = await prisma.contestSquadFinish.findMany({ where: { contestId }, select: { leagueId: true, championshipYear: true, squadId: true, contestId: true, place: true, tiedCount: true, rankedEntryCount: true } });
      await writeSquadFinishes(prisma, contestId, [...earlier, { ...contest, contestId, squadId, place, tiedCount: 1, rankedEntryCount: 4 }]);
    },
    seasonId: async (championshipYear) => (await prisma.sportLeagueSeason.findFirstOrThrow({ where: { sportLeagueId: sportLeague.id, championshipYear }, select: { id: true } })).id,
  };
}

function inMemoryWorld(): CupsWorld {
  const cups = new InMemoryCups();
  const sportLeagueId = randomUUID();
  const leagueId = randomUUID();
  const otherLeagueId = randomUUID();
  const definition = seasonCupDefinition(sportLeagueId);
  cups.definitions.push(definition);
  return {
    cups,
    sportLeagueId,
    leagueId,
    otherLeagueId,
    definitionId: definition.id,
    contest: async (seed) => {
      const status = seed.status ?? ContestStatus.COMPLETED;
      const championshipYear = seed.championshipYear ?? YEAR;
      const contestId = randomUUID();
      const seasonSlotId = randomUUID();
      const slotDefinitionId = randomUUID();
      const startsAt = new Date(seed.startDate);
      const endsAt = status === ContestStatus.COMPLETED ? new Date(startsAt.getTime() + 3 * 86_400_000) : null;
      cups.seasonSlots.push({ id: seasonSlotId, sportLeagueId, championshipYear, slotDefinitionId, status: SeasonSlotStatus.SCHEDULED, endsAt: null, lastDay: null, event: null });
      cups.contests.push({
        id: contestId, name: contestId, status, contestType: ContestType.TIERED, countsInCups: false, slotDefinitionIds: [slotDefinitionId],
        firstEventStartsAt: startsAt, completedAt: endsAt, leagueId: seed.inOtherLeague ? otherLeagueId : leagueId, championshipYear, sportLeagueId,
      });
      return { contestId, seasonSlotId };
    },
    squad: async () => randomUUID(),
    finish: async (contestId, squadId, place) => {
      cups.finishes.push({ contestId, squadId, place, tiedCount: 1, rankedEntryCount: 4 });
    },
    seasonId: async (championshipYear) => cups.season(sportLeagueId, championshipYear).id,
  };
}

const key = (w: CupsWorld, championshipYear = YEAR, leagueId = w.leagueId) => ({ leagueId, championshipYear, sportLeagueId: w.sportLeagueId, cupDefinitionId: w.definitionId });

describeRepositoryContract<CupsWorld>(
  'CupRepository',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('CupRepository.findDefinitions', () => {
      it('answers the asked sport leagues\' cup definitions and none of a sport league not asked', async () => {
        const w = world();
        expect((await w.cups.findDefinitions([w.sportLeagueId])).map((definition) => definition.id)).toEqual([w.definitionId]);
        expect(await w.cups.findDefinitions([randomUUID()])).toEqual([]);
      });
    });

    describe('CupRepository.findSeasons', () => {
      it('answers each asked Season once with its own slots and an unstated schedule, none of another year\'s', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ startDate: '2026-05-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const seasons = await w.cups.findSeasons([{ sportLeagueId: w.sportLeagueId, championshipYear: YEAR }]);
        expect(seasons.map((season) => [season.sportLeagueId, season.championshipYear, season.scheduleState, season.slots.length])).toEqual([[w.sportLeagueId, YEAR, null, 2]]);
      });
    });

    describe('CupRepository.findOpenAllSlotsCupsOfSeason and CupRepository.countOpenAllSlotsCupsOfSeason', () => {
      it('answers and counts every league\'s open all-slots cup of the Season, not a crowned one or another year\'s', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const mine = await w.cups.ensure(key(w));
        const crowned = await w.cups.ensure(key(w, YEAR, w.otherLeagueId));
        await w.cups.crown(crowned.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [] });
        await w.cups.ensure(key(w, 2027));
        const seasonId = await w.seasonId(YEAR);

        expect((await w.cups.findOpenAllSlotsCupsOfSeason(seasonId)).map((cup) => cup.id)).toEqual([mine.id]);
        expect(await w.cups.countOpenAllSlotsCupsOfSeason(seasonId)).toBe(1);
        expect(await w.cups.findOpenAllSlotsCupsOfSeason(randomUUID())).toEqual([]);
        expect(await w.cups.countOpenAllSlotsCupsOfSeason(randomUUID())).toBe(0);
      });
    });

    describe('CupRepository.findOpenCupsCoveringSlot', () => {
      it('answers every league\'s open cup on the slot\'s Season, not a crowned one or another year\'s', async () => {
        const w = world();
        const { seasonSlotId } = await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const mine = await w.cups.ensure(key(w));
        const crowned = await w.cups.ensure(key(w, YEAR, w.otherLeagueId));
        await w.cups.crown(crowned.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [] });
        await w.cups.ensure(key(w, 2027));
        expect((await w.cups.findOpenCupsCoveringSlot(seasonSlotId)).map((cup) => cup.id)).toEqual([mine.id]);
        expect(await w.cups.findOpenCupsCoveringSlot(randomUUID())).toEqual([]);
      });
    });

    describe('CupRepository.findLeagueContest', () => {
      it('answers the contest with its league and Season, and null for a contest that is gone', async () => {
        const w = world();
        const { contestId } = await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        expect(await w.cups.findLeagueContest(contestId)).toMatchObject({ leagueId: w.leagueId, championshipYear: 2027, sportLeagueId: w.sportLeagueId, contest: { id: contestId } });
        expect(await w.cups.findLeagueContest(randomUUID())).toBeNull();
      });
    });

    describe('CupRepository.ensure', () => {
      it('makes one cup per league, Season and definition, answering the same cup when asked again', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const first = await w.cups.ensure(key(w));
        expect((await w.cups.ensure(key(w))).id).toBe(first.id);
        expect((await w.cups.ensure(key(w, 2027))).id).not.toBe(first.id);
        expect((await w.cups.ensure(key(w, YEAR, w.otherLeagueId))).id).not.toBe(first.id);
      });
    });

    describe('CupRepository.findById', () => {
      it('answers the cup by its id, and null for no cup', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        const cup = await w.cups.ensure(key(w));
        expect(await w.cups.findById(cup.id)).toMatchObject(key(w));
        expect(await w.cups.findById(randomUUID())).toBeNull();
      });
    });

    describe('CupRepository.findByLeagueSeason', () => {
      it('answers the league\'s cups of the year, not another year\'s or another league\'s', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const mine = await w.cups.ensure(key(w));
        await w.cups.ensure(key(w, 2027));
        await w.cups.ensure(key(w, YEAR, w.otherLeagueId));
        expect((await w.cups.findByLeagueSeason(w.leagueId, YEAR)).map((cup) => cup.id)).toEqual([mine.id]);
      });
    });

    /** The league's crowned 2025 cup and its open 2026 and 2027 ones, 2027's made first, and another league's open 2026 cup. */
    async function openAndCrowned(w: CupsWorld) {
      await w.contest({ startDate: '2025-04-09T12:00:00.000Z', championshipYear: 2025 });
      await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
      await w.contest({ startDate: '2027-04-09T12:00:00.000Z', championshipYear: 2027 });
      const next = await w.cups.ensure(key(w, 2027));
      const current = await w.cups.ensure(key(w));
      const crowned = await w.cups.ensure(key(w, 2025));
      await w.cups.crown(crowned.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [] });
      await w.cups.ensure(key(w, YEAR, w.otherLeagueId));
      return { next, current };
    }

    describe('CupRepository.findOpenByLeagueYear', () => {
      it('answers the league\'s open cups of the year, not a crowned one, another year\'s or another league\'s', async () => {
        const w = world();
        const { current } = await openAndCrowned(w);
        expect((await w.cups.findOpenByLeagueYear(w.leagueId, YEAR)).map((cup) => cup.id)).toEqual([current.id]);
        expect(await w.cups.findOpenByLeagueYear(w.leagueId, 2025)).toEqual([]);
      });
    });

    describe('CupRepository.findOpenByLeague', () => {
      it('answers every year\'s open cups of the league oldest first, none crowned and none of another league', async () => {
        const w = world();
        const { next, current } = await openAndCrowned(w);
        expect((await w.cups.findOpenByLeague(w.leagueId)).map((cup) => cup.id)).toEqual([next.id, current.id]);
      });
    });

    describe('CupRepository.findOpenCupYears', () => {
      it('answers the years the league has an open cup and a contest past draft, newest first, leaving out a year whose cup is crowned', async () => {
        const w = world();
        await openAndCrowned(w);
        await w.contest({ startDate: '2028-04-09T12:00:00.000Z', championshipYear: 2028, status: ContestStatus.DRAFT });
        await w.cups.ensure(key(w, 2028));
        expect(await w.cups.findOpenCupYears(w.leagueId)).toEqual([2027, 2026]);
      });
    });

    describe('CupRepository.findContestsOfSeasons', () => {
      it('answers the league\'s contests of the Seasons named by first event start, leaving out drafts, other years and other leagues, and none for no Season', async () => {
        const w = world();
        const later = await w.contest({ startDate: '2026-06-18T12:00:00.000Z', status: ContestStatus.ACTIVE });
        const earlier = await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        const next = await w.contest({ startDate: '2027-04-09T12:00:00.000Z', championshipYear: 2027 });
        await w.contest({ startDate: '2025-04-09T12:00:00.000Z', championshipYear: 2025 });
        await w.contest({ startDate: '2026-05-01T12:00:00.000Z', status: ContestStatus.DRAFT });
        await w.contest({ startDate: '2026-05-02T12:00:00.000Z', inOtherLeague: true });
        const of = async (...years: number[]) => (await w.cups.findContestsOfSeasons(w.leagueId, years.map((championshipYear) => ({ championshipYear, sportLeagueId: w.sportLeagueId }))))
          .map((row) => [row.contest.id, row.championshipYear]);
        expect(await of(YEAR)).toEqual([[earlier.contestId, YEAR], [later.contestId, YEAR]]);
        expect(await of(2027, YEAR)).toEqual([[earlier.contestId, YEAR], [later.contestId, YEAR], [next.contestId, 2027]]);
        expect(await of()).toEqual([]);
      });
    });

    describe('CupRepository.findCountableContestsOfSeasons', () => {
      it('answers the same contests as the Cups page\'s list, each with its slots and when it went final, null for a live one, and none for no Season', async () => {
        const w = world();
        const live = await w.contest({ startDate: '2026-06-18T12:00:00.000Z', status: ContestStatus.ACTIVE });
        const final = await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ startDate: '2025-04-09T12:00:00.000Z', championshipYear: 2025 });
        await w.contest({ startDate: '2026-05-01T12:00:00.000Z', status: ContestStatus.DRAFT });
        await w.contest({ startDate: '2026-05-02T12:00:00.000Z', inOtherLeague: true });
        const seasons = [{ championshipYear: YEAR, sportLeagueId: w.sportLeagueId }];

        const rows = await w.cups.findCountableContestsOfSeasons(w.leagueId, seasons);

        expect(new Map(rows.map((row) => [row.contest.id, row.contest.completedAt]))).toEqual(new Map([[final.contestId, new Date('2026-04-12T12:00:00.000Z')], [live.contestId, null]]));
        const byContest = (left: { contest: { id: string } }, right: { contest: { id: string } }) => left.contest.id.localeCompare(right.contest.id);
        expect([...rows].sort(byContest)).toEqual((await w.cups.findContestsOfSeasons(w.leagueId, seasons))
          .map(({ championshipYear, sportLeagueId, contest: { name: _name, firstEventStartsAt: _firstEventStartsAt, ...contest } }) => ({ championshipYear, sportLeagueId, contest })).sort(byContest));
        expect(await w.cups.findCountableContestsOfSeasons(w.leagueId, [])).toEqual([]);
      });
    });

    describe('CupRepository.findFinishes', () => {
      it('answers the finishes of the asked contests, none of another contest', async () => {
        const w = world();
        const [asked, other] = [await w.contest({ startDate: '2026-04-09T12:00:00.000Z' }), await w.contest({ startDate: '2026-05-09T12:00:00.000Z' })];
        const squad = await w.squad();
        await w.finish(asked.contestId, squad, 2);
        await w.finish(other.contestId, squad, 1);
        expect((await w.cups.findFinishes([asked.contestId])).map((row) => [row.contestId, row.squadId, row.place])).toEqual([[asked.contestId, squad, 2]]);
      });
    });

    describe('CupRepository.crown', () => {
      it('[leaves-others] crowns an open cup once (moveCupStatus), answering null the second time, and leaves another league\'s open cup open', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        const cup = await w.cups.ensure(key(w));
        const other = await w.cups.ensure(key(w, YEAR, w.otherLeagueId));
        expect((await w.cups.crown(cup.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [] }))).toMatchObject({ status: 'crowned', cup: { status: 'CROWNED' } });
        expect(await w.cups.crown(cup.id, { crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, contests: [], standings: [] })).toEqual({ status: 'notCrowned' });
        expect((await w.cups.findById(other.id))?.status).toBe('OPEN');
      });
    });
  },
);
