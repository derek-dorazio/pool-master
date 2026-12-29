/**
 * The league cups' contract: the same cases against the owners' Postgres readers (PrismaCupRepository,
 * the contests' cup contests, the sport catalog's Seasons, the events on their slots and `CupContests`,
 * which joins them) and the in-memory fake the cup and history service tests use (rules/testing-rules.md §2 *In-memory fakes*). Each Postgres
 * world has a sport league of its own, so its Seasons hold only the case's slots.
 */
import { randomUUID } from 'node:crypto';
import type { ChampionshipEventReader, ChampionshipSeasonReader, ContestFinishRepository, CupCrowningRecord, CupKey, CupRepository } from '@poolmaster/shared/db';
import { ContestStatus, ContestType, SeasonSlotStatus, Sport } from '@poolmaster/shared/domain';
import type { CupContests } from '../../../packages/core-api/src/modules/cups/cup-contests';
import { contestOnEvents } from '../../support/contest-rows';
import { fixtureSeasonId, freshEventEdition } from '../../support/event-edition';
import { createSlottedEvent } from '../../support/slotted-events';
import { InMemoryCups, seasonCupDefinition } from '../../support/in-memory-cups';
import { expectDefined } from '../../support/expect-defined';
import { STANDARD_PROFILE } from '../../support/points-profiles';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { asWriteRouteCalls, cleanupTestData, ensureSeasonCupDefinition, getPrisma, integrationAdapters, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { seedLeague } from './postgres-rows';
import { writeSquadFinishes } from '../../support/settled-standings';

const YEAR = 2026;

interface ContestSeed {
  championshipYear?: number;
  status?: ContestStatus;
  startDate: string;
  inOtherLeague?: boolean;
}

interface CupsWorld {
  cups: CupRepository;
  cupContests: Pick<CupContests, 'findContest' | 'findCountable' | 'findListed' | 'findIdsCountedInCups'>;
  seasons: Pick<ChampionshipSeasonReader, 'findIdentities' | 'findCupSeasons'>;
  events: Pick<ChampionshipEventReader, 'findNamesOnSlots'>;
  finishes: Pick<ContestFinishRepository, 'findOfContests'>;
  sportLeagueId: string;
  leagueId: string;
  otherLeagueId: string;
  /** The sport league's Season cup definition. */
  definitionId: string;
  contest(seed: ContestSeed): Promise<{ contestId: string; seasonSlotId: string }>;
  squad(): Promise<string>;
  finish(contestId: string, squadId: string, place: number): Promise<void>;
  /** The id of the sport league's Season of the year, made when it has none. */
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
  const owners = integrationOwners();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Cup Contract Tour ${randomUUID().slice(0, 8)}` },
    select: { id: true },
  });
  sportLeagueIds.push(sportLeague.id);
  const { leagueId, commissionerId } = await seedLeague('Cup Contract');
  const { leagueId: otherLeagueId } = await seedLeague('Cup Contract Other');
  return {
    cups: asWriteRouteCalls(owners.cups.cups),
    cupContests: integrationAdapters().cupContests,
    seasons: owners.sportCatalog.championshipSeasons,
    events: owners.events.championshipEvents,
    finishes: owners.championship.contestFinishes,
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
    seasonId: (championshipYear) => fixtureSeasonId(prisma, sportLeague.id, championshipYear),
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
    cupContests: cups.cupContests,
    seasons: cups.championshipSeasons,
    events: cups.championshipEvents,
    finishes: cups.contestFinishes,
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
      cups.seasonSlots.push({ id: seasonSlotId, sportLeagueId, championshipYear, slotDefinitionId, status: SeasonSlotStatus.SCHEDULED, endsAt: null, lastDay: null, event: { name: `Event of ${contestId}`, weekName: null } });
      cups.contests.push({
        id: contestId, name: contestId, status, contestType: ContestType.TIERED, countsInCups: false, slotDefinitionIds: [slotDefinitionId],
        firstEventStartsAt: startsAt, completedAt: endsAt, leagueId: seed.inOtherLeague ? otherLeagueId : leagueId, championshipYear, sportLeagueId,
      });
      return { contestId, seasonSlotId };
    },
    squad: async () => randomUUID(),
    finish: async (contestId, squadId, place) => {
      const { leagueId: ofLeague, championshipYear } = expectDefined(cups.contests.find((contest) => contest.id === contestId));
      cups.finishes.push({ leagueId: ofLeague, championshipYear, contestId, squadId, place, tiedCount: 1, rankedEntryCount: 4 });
    },
    seasonId: async (championshipYear) => cups.season(sportLeagueId, championshipYear).id,
  };
}

const key = async (w: CupsWorld, championshipYear = YEAR, leagueId = w.leagueId): Promise<CupKey> =>
  ({ leagueId, sportLeagueId: w.sportLeagueId, sportLeagueSeasonId: await w.seasonId(championshipYear), cupDefinitionId: w.definitionId });

/** A crowning with `standings` and nothing counted. */
const crowning = (championshipYear = YEAR, standings: CupCrowningRecord['standings'] = []): CupCrowningRecord =>
  ({ crownedAt: new Date(), pointsProfileId: STANDARD_PROFILE.id, championshipYear, sportLeagueName: 'Contract Tour', contests: [], standings });

describeRepositoryContract<CupsWorld>(
  'CupRepository',
  { postgres: postgresWorld, inMemory: inMemoryWorld },
  (world) => {
    describe('CupRepository.findDefinitions', () => {
      it('answers the definitions with the ids named, and none for an id with none', async () => {
        const w = world();
        expect((await w.cups.findDefinitions([w.definitionId, randomUUID()])).map((definition) => definition.id)).toEqual([w.definitionId]);
        expect(await w.cups.findDefinitions([])).toEqual([]);
      });
    });

    describe('CupRepository.findDefinitionsOfSeason', () => {
      it('answers the cup definitions of the Season\'s sports league, and none for a Season that is not there', async () => {
        const w = world();
        expect((await w.cups.findDefinitionsOfSeason(await w.seasonId(YEAR))).map((definition) => definition.id)).toEqual([w.definitionId]);
        expect(await w.cups.findDefinitionsOfSeason(randomUUID())).toEqual([]);
      });
    });

    describe('CupRepository.findCountingRules', () => {
      it('answers what each of the league\'s cups of the years counts with its Season, a crowned one\'s too, not another year\'s or another league\'s, and none for no year', async () => {
        const w = world();
        const [current, next] = [await w.seasonId(YEAR), await w.seasonId(2027)];
        await w.cups.ensure(await key(w));
        await w.cups.crown((await w.cups.ensure(await key(w, 2027))).id, crowning(2027));
        await w.cups.ensure(await key(w, 2028));
        await w.cups.ensure(await key(w, YEAR, w.otherLeagueId));
        const rules = await w.cups.findCountingRules(w.leagueId, [YEAR, 2027]);
        expect(new Map(rules.map((rule) => [rule.sportLeagueSeasonId, rule.definition.id]))).toEqual(new Map([[current, w.definitionId], [next, w.definitionId]]));
        expect(rules).toHaveLength(2);
        expect(await w.cups.findCountingRules(w.leagueId, [])).toEqual([]);
      });
    });

    describe('CupRepository.countOpenByLeagueYear', () => {
      it('counts the league\'s open cups of the year, not a crowned one, another year\'s or another league\'s', async () => {
        const w = world();
        await openAndCrowned(w);
        expect([await w.cups.countOpenByLeagueYear(w.leagueId, YEAR), await w.cups.countOpenByLeagueYear(w.leagueId, 2025)]).toEqual([1, 0]);
      });
    });

    describe('CupRepository.countSavedStandingsOfSquad', () => {
      it('counts the crowned cups the squad stands in, not another squad\'s, and 0 for a squad in none', async () => {
        const w = world();
        const [ann, bo, cy] = [await w.squad(), await w.squad(), await w.squad()];
        const standing = (cupId: string, squadId: string, position: number) => ({ cupId, squadId, position, displayPosition: String(position), points: 0, wins: 0, podiums: 0, contestsCounted: 0, trophy: null });
        for (const year of [2025, YEAR]) {
          const { id } = await w.cups.ensure(await key(w, year));
          await w.cups.crown(id, crowning(year, year === YEAR ? [standing(id, ann, 1), standing(id, bo, 2)] : [standing(id, ann, 1)]));
        }
        expect(await Promise.all([ann, bo, cy].map((squad) => w.cups.countSavedStandingsOfSquad(squad)))).toEqual([2, 1, 0]);
      });
    });

    describe('ChampionshipSeasonReader.findIdentities', () => {
      it('answers each Season\'s year and sports league by its id, leaving out an id with no Season', async () => {
        const w = world();
        const seasonId = await w.seasonId(YEAR);
        const found = await w.seasons.findIdentities([seasonId, randomUUID()]);
        expect([...found].map(([id, season]) => [id, season.id, season.championshipYear, season.sportLeagueId])).toEqual([[seasonId, seasonId, YEAR, w.sportLeagueId]]);
      });
    });

    describe('ChampionshipEventReader.findNamesOnSlots', () => {
      it('answers the name of the event on each slot named, none for a slot not named, and none for no slot', async () => {
        const w = world();
        const { seasonSlotId } = await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ startDate: '2026-05-09T12:00:00.000Z' });
        const names = await w.events.findNamesOnSlots([seasonSlotId, randomUUID()]);
        expect([...names].map(([slotId, event]) => [slotId, event.name.name !== null, event.name.weekName])).toEqual([[seasonSlotId, true, null]]);
        expect(await w.events.findNamesOnSlots([])).toEqual(new Map());
      });
    });

    describe('ChampionshipSeasonReader.findCupSeasons', () => {
      it('answers each asked Season once with its own slots and an unstated schedule, none of another year\'s', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ startDate: '2026-05-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const seasonId = await w.seasonId(YEAR);
        const seasons = await w.seasons.findCupSeasons([seasonId, seasonId]);
        expect(seasons.map((season) => [season.sportLeagueSeasonId, season.scheduleState, season.slots.length])).toEqual([[seasonId, null, 2]]);
      });
    });

    describe('CupRepository.findOpenAllSlotsCupsOfSeason and CupRepository.countOpenAllSlotsCupsOfSeason', () => {
      it('answers and counts every league\'s open all-slots cup of the Season, not a crowned one or another year\'s', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const mine = await w.cups.ensure(await key(w));
        const crowned = await w.cups.ensure(await key(w, YEAR, w.otherLeagueId));
        await w.cups.crown(crowned.id, crowning());
        await w.cups.ensure(await key(w, 2027));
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
        const mine = await w.cups.ensure(await key(w));
        const crowned = await w.cups.ensure(await key(w, YEAR, w.otherLeagueId));
        await w.cups.crown(crowned.id, crowning());
        await w.cups.ensure(await key(w, 2027));
        expect((await w.cups.findOpenCupsCoveringSlot(seasonSlotId)).map((cup) => cup.id)).toEqual([mine.id]);
        expect(await w.cups.findOpenCupsCoveringSlot(randomUUID())).toEqual([]);
      });
    });

    describe('CupContests.findContest', () => {
      it('answers the contest with its league and Season, and null for a contest that is gone', async () => {
        const w = world();
        const { contestId } = await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        expect(await w.cupContests.findContest(contestId)).toMatchObject({ id: contestId, leagueId: w.leagueId, sportLeagueSeasonId: await w.seasonId(2027) });
        expect(await w.cupContests.findContest(randomUUID())).toBeNull();
      });
    });

    describe('CupRepository.ensure', () => {
      it('makes one cup per league, Season and definition, answering the same cup when asked again', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const first = await w.cups.ensure(await key(w));
        expect((await w.cups.ensure(await key(w))).id).toBe(first.id);
        expect((await w.cups.ensure(await key(w, 2027))).id).not.toBe(first.id);
        expect((await w.cups.ensure(await key(w, YEAR, w.otherLeagueId))).id).not.toBe(first.id);
      });
    });

    describe('CupRepository.findById', () => {
      it('answers the cup by its id, and null for no cup', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        const cup = await w.cups.ensure(await key(w));
        expect(await w.cups.findById(cup.id)).toMatchObject(await key(w));
        expect(await w.cups.findById(randomUUID())).toBeNull();
      });
    });

    describe('CupRepository.findByLeagueSeason', () => {
      it('answers the league\'s cups of the year, not another year\'s or another league\'s', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ championshipYear: 2027, startDate: '2027-04-09T12:00:00.000Z' });
        const mine = await w.cups.ensure(await key(w));
        await w.cups.ensure(await key(w, 2027));
        await w.cups.ensure(await key(w, YEAR, w.otherLeagueId));
        expect((await w.cups.findByLeagueSeason(w.leagueId, await w.seasonId(YEAR))).map((cup) => cup.id)).toEqual([mine.id]);
      });
    });

    /** The league's crowned 2025 cup and its open 2026 and 2027 ones, 2027's made first, and another league's open 2026 cup. */
    async function openAndCrowned(w: CupsWorld) {
      await w.contest({ startDate: '2025-04-09T12:00:00.000Z', championshipYear: 2025 });
      await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
      await w.contest({ startDate: '2027-04-09T12:00:00.000Z', championshipYear: 2027 });
      const next = await w.cups.ensure(await key(w, 2027));
      const current = await w.cups.ensure(await key(w));
      const crowned = await w.cups.ensure(await key(w, 2025));
      await w.cups.crown(crowned.id, crowning());
      await w.cups.ensure(await key(w, YEAR, w.otherLeagueId));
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

    describe('CupContests.findListed', () => {
      it('answers the league\'s contests of the Seasons named by first event start, leaving out drafts, other years and other leagues, and none for no Season', async () => {
        const w = world();
        const later = await w.contest({ startDate: '2026-06-18T12:00:00.000Z', status: ContestStatus.ACTIVE });
        const earlier = await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        const next = await w.contest({ startDate: '2027-04-09T12:00:00.000Z', championshipYear: 2027 });
        await w.contest({ startDate: '2025-04-09T12:00:00.000Z', championshipYear: 2025 });
        await w.contest({ startDate: '2026-05-01T12:00:00.000Z', status: ContestStatus.DRAFT });
        await w.contest({ startDate: '2026-05-02T12:00:00.000Z', inOtherLeague: true });
        const of = async (...years: number[]) => (await w.cupContests.findListed(w.leagueId, await Promise.all(years.map((year) => w.seasonId(year)))))
          .map((row) => [row.id, row.sportLeagueSeasonId]);
        const [current, following] = [await w.seasonId(YEAR), await w.seasonId(2027)];
        expect(await of(YEAR)).toEqual([[earlier.contestId, current], [later.contestId, current]]);
        expect(await of(2027, YEAR)).toEqual([[earlier.contestId, current], [later.contestId, current], [next.contestId, following]]);
        expect(await of()).toEqual([]);
      });
    });

    describe('CupContests.findCountable', () => {
      it('answers the same contests as the Cups page\'s list, each with its slots and when it went final, null for a live one, and none for no Season', async () => {
        const w = world();
        const live = await w.contest({ startDate: '2026-06-18T12:00:00.000Z', status: ContestStatus.ACTIVE });
        const final = await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.contest({ startDate: '2025-04-09T12:00:00.000Z', championshipYear: 2025 });
        await w.contest({ startDate: '2026-05-01T12:00:00.000Z', status: ContestStatus.DRAFT });
        await w.contest({ startDate: '2026-05-02T12:00:00.000Z', inOtherLeague: true });
        const seasonIds = [await w.seasonId(YEAR)];

        const rows = await w.cupContests.findCountable(w.leagueId, seasonIds);

        expect(new Map(rows.map((row) => [row.id, row.completedAt]))).toEqual(new Map([[final.contestId, new Date('2026-04-12T12:00:00.000Z')], [live.contestId, null]]));
        const byId = (left: { id: string }, right: { id: string }) => left.id.localeCompare(right.id);
        expect([...rows].sort(byId)).toEqual((await w.cupContests.findListed(w.leagueId, seasonIds)).map(({ firstEventStartsAt: _firstEventStartsAt, ...contest }) => contest).sort(byId));
        expect(await w.cupContests.findCountable(w.leagueId, [])).toEqual([]);
      });
    });

    describe('CupContests.findIdsCountedInCups', () => {
      it('answers none while no setup of the year\'s contests counts in cups, and none for no year', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        await w.cups.ensure(await key(w));
        expect(await w.cupContests.findIdsCountedInCups(w.leagueId, [YEAR])).toEqual(new Set());
        expect(await w.cupContests.findIdsCountedInCups(w.leagueId, [])).toEqual(new Set());
      });
    });

    describe('ContestFinishRepository.findOfContests', () => {
      it('answers the finishes of the asked contests, none of another contest', async () => {
        const w = world();
        const [asked, other] = [await w.contest({ startDate: '2026-04-09T12:00:00.000Z' }), await w.contest({ startDate: '2026-05-09T12:00:00.000Z' })];
        const squad = await w.squad();
        await w.finish(asked.contestId, squad, 2);
        await w.finish(other.contestId, squad, 1);
        expect((await w.finishes.findOfContests([asked.contestId])).map((row) => [row.contestId, row.squadId, row.place])).toEqual([[asked.contestId, squad, 2]]);
      });
    });

    describe('CupRepository.crown', () => {
      it('[leaves-others] crowns an open cup once (moveCupStatus), answering notCrowned the second time, and leaves another league\'s open cup open', async () => {
        const w = world();
        await w.contest({ startDate: '2026-04-09T12:00:00.000Z' });
        const cup = await w.cups.ensure(await key(w));
        const other = await w.cups.ensure(await key(w, YEAR, w.otherLeagueId));
        expect((await w.cups.crown(cup.id, crowning()))).toMatchObject({ status: 'crowned', cup: { status: 'CROWNED' } });
        expect(await w.cups.crown(cup.id, crowning())).toEqual({ status: 'notCrowned' });
        expect((await w.cups.findById(other.id))?.status).toBe('OPEN');
      });
    });
  },
);
