/**
 * Prisma adapter for the CupRepository port (#841).
 */

import type { Prisma } from '@prisma/client';
import type { CountableCupContest, CupContestFinish, CupCrownResult, CupCrowningRecord, CupKey, CupRepository, CupSeason, CupSeasonSlot, LeagueCupContest } from '@poolmaster/shared/db';
import { ContestStatus, CUP_INITIAL_STATUS, CupCoverage, CupStatus, statedDayOf, type Cup, type CupDefinition, type CupStatusMove } from '@poolmaster/shared/domain';
import { COVERED_SLOT_ORDER } from './prisma-contest-repository';
import { SLOT_END_SELECT, slotEndsByOf } from './season-slot-select';
import { eventNameIn, eventNamesOf } from './event-names';
import type { RowLocks } from './row-locks';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/** A commissioner's crowning: an OPEN cup is crowned. */
const CROWN: CupStatusMove<typeof CupStatus.CROWNED> = { from: [CupStatus.OPEN], to: CupStatus.CROWNED };

const CUP_SELECT = {
  id: true,
  leagueId: true,
  sportLeagueSeason: { select: { championshipYear: true } },
  sportLeagueId: true,
  cupDefinitionId: true,
  status: true,
  crownedAt: true,
  createdAt: true,
} as const;

type CupRow = Prisma.CupGetPayload<{ select: typeof CUP_SELECT }>;

/** The open all-slots cups, of every league, on one Season (#2644): what its schedule stated complete can crown. */
function openAllSlotsCupsOf(sportLeagueSeasonId: string) {
  return { sportLeagueSeasonId, status: CupStatus.OPEN, cupDefinition: { coverage: CupCoverage.ALL_SLOTS } } as const satisfies Prisma.CupWhereInput;
}

function toCup(row: CupRow): Cup {
  return {
    id: row.id,
    leagueId: row.leagueId,
    championshipYear: row.sportLeagueSeason.championshipYear,
    sportLeagueId: row.sportLeagueId,
    cupDefinitionId: row.cupDefinitionId,
    status: row.status,
    crownedAt: row.crownedAt,
    createdAt: row.createdAt,
  };
}

/** What decides whether a contest counts in a cup and when it went final: the columns `toCountable` reads. */
const COUNTABLE_CONTEST_SELECT = {
  id: true,
  status: true,
  contestType: true,
  endsAt: true,
  sportLeagueSeason: { select: { championshipYear: true, sportLeagueId: true } },
  seasonSlots: { select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } },
  // Whether its setup can count in a cup (#2036), read through its template.
  configuration: { select: { template: { select: { countsInCups: true } } } },
} as const satisfies Prisma.ContestSelect;

const CUP_CONTEST_SELECT = {
  ...COUNTABLE_CONTEST_SELECT,
  leagueId: true,
  name: true,
  // Every covered slot, in order: the cup counting rule reads their definitions, and the first
  // one's event is when the contest starts in its cup's list.
  seasonSlots: {
    orderBy: COVERED_SLOT_ORDER,
    select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true, eventSlot: { select: { sportEvent: { select: { startDate: true } } } } } } },
  },
} satisfies Prisma.ContestSelect;

function toCountable(row: Prisma.ContestGetPayload<{ select: typeof COUNTABLE_CONTEST_SELECT }>): CountableCupContest {
  return {
    id: row.id,
    status: row.status,
    contestType: row.contestType,
    countsInCups: row.configuration?.template.countsInCups ?? false,
    slotDefinitionIds: row.seasonSlots.map((covered) => covered.seasonSlot.sportLeagueCompetitionSlotId),
    completedAt: row.status === ContestStatus.COMPLETED ? row.endsAt : null,
  };
}

/** The league's contests of the Seasons named that a cup can list, drafts left out. */
function contestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>) {
  return {
    leagueId,
    sportLeagueSeason: { OR: seasons.map(({ sportLeagueId, championshipYear }) => ({ sportLeagueId, championshipYear })) },
    status: { not: ContestStatus.DRAFT },
  } satisfies Prisma.ContestWhereInput;
}

type CupContestRow = Prisma.ContestGetPayload<{ select: typeof CUP_CONTEST_SELECT }>;

const NOT_CROWNED = { status: 'notCrowned' } as const satisfies CupCrownResult;

/** Contests with the cup each counts toward, by first event start: the contest's Season names it (#2014). */
function toCupContests(rows: readonly CupContestRow[]): LeagueCupContest[] {
  return rows
    .flatMap((row) => {
      const firstEvent = row.seasonSlots.at(0)?.seasonSlot.eventSlot?.sportEvent;
      return firstEvent === undefined ? [] : [{
        leagueId: row.leagueId,
        championshipYear: row.sportLeagueSeason.championshipYear,
        sportLeagueId: row.sportLeagueSeason.sportLeagueId,
        contest: {
          ...toCountable(row),
          name: row.name,
          firstEventStartsAt: firstEvent.startDate,
        },
      }];
    })
    .sort((left, right) => left.contest.firstEventStartsAt.getTime() - right.contest.firstEventStartsAt.getTime()
      || left.contest.id.localeCompare(right.contest.id));
}

export class PrismaCupRepository implements CupRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: Pick<RowLocks, 'leagueAndTeams'>) {}

  async ensure(key: CupKey): Promise<Cup> {
    // A cup is keyed by its Season (#2014) and its definition (#2036).
    const season = await this.prisma.sportLeagueSeason.findUniqueOrThrow({
      where: { sportLeagueId_championshipYear: { sportLeagueId: key.sportLeagueId, championshipYear: key.championshipYear } },
      select: { id: true },
    });
    return toCup(await this.prisma.cup.upsert({
      where: { leagueId_sportLeagueSeasonId_cupDefinitionId: { leagueId: key.leagueId, sportLeagueSeasonId: season.id, cupDefinitionId: key.cupDefinitionId } },
      create: { leagueId: key.leagueId, sportLeagueId: key.sportLeagueId, sportLeagueSeasonId: season.id, cupDefinitionId: key.cupDefinitionId, status: CUP_INITIAL_STATUS },
      update: {},
      select: CUP_SELECT,
    }));
  }

  async findDefinitions(sportLeagueIds: readonly string[]): Promise<CupDefinition[]> {
    if (sportLeagueIds.length === 0) {
      return [];
    }
    const rows = await this.prisma.sportLeagueCupDefinition.findMany({
      where: { sportLeagueId: { in: [...new Set(sportLeagueIds)] } },
      orderBy: [{ sportLeagueId: 'asc' }, { key: 'asc' }],
      select: {
        id: true,
        sportLeagueId: true,
        key: true,
        coverage: true,
        nameKind: true,
        properName: true,
        slots: { select: { sportLeagueCompetitionSlotId: true } },
        contestTypes: { select: { contestType: true } },
      },
    });
    return rows.map(({ slots, contestTypes, ...row }) => ({
      ...row,
      slotDefinitionIds: slots.map((slot) => slot.sportLeagueCompetitionSlotId),
      contestTypes: contestTypes.map((type) => type.contestType),
    }));
  }

  async findSeasons(seasons: ReadonlyArray<Pick<CupKey, 'sportLeagueId' | 'championshipYear'>>): Promise<CupSeason[]> {
    if (seasons.length === 0) {
      return [];
    }
    // The Seasons by their (sports league, year) key, each with its schedule state and real slots.
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { OR: seasons.map((season) => ({ sportLeagueId: season.sportLeagueId, championshipYear: season.championshipYear })) },
      select: {
        sportLeagueId: true,
        championshipYear: true,
        scheduleState: true,
        slots: {
          where: { isTestData: false },
          select: {
            sportLeagueCompetitionSlotId: true,
            status: true,
            ...SLOT_END_SELECT,
            windowEndsAt: true,
            eventSlot: { select: { sportEvent: { select: { id: true, name: true } } } },
          },
        },
      },
    });
    const names = await eventNamesOf(this.prisma, rows.flatMap((season) => season.slots.flatMap((row) => (row.eventSlot === null ? [] : [row.eventSlot.sportEvent]))));
    return rows.map((season) => ({
      sportLeagueId: season.sportLeagueId,
      championshipYear: season.championshipYear,
      scheduleState: season.scheduleState,
      slots: season.slots.map((row): CupSeasonSlot => ({
        slotDefinitionId: row.sportLeagueCompetitionSlotId,
        status: row.status,
        endsAt: slotEndsByOf(row) ?? row.windowEndsAt,
        lastDay: statedDayOf(row.endsAt, row.endsAtPrecision),
        event: row.eventSlot === null ? null : eventNameIn(names, row.eventSlot.sportEvent.id),
      })),
    }));
  }

  async findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]> {
    const rows = await this.prisma.cup.findMany({
      where: openAllSlotsCupsOf(sportLeagueSeasonId),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CUP_SELECT,
    });
    return rows.map(toCup);
  }

  async countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<number> {
    return this.prisma.cup.count({ where: openAllSlotsCupsOf(sportLeagueSeasonId) });
  }

  async findOpenCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId },
      select: { sportLeagueSeasonId: true, sportLeagueCompetitionSlotId: true },
    });
    if (slot === null) {
      return [];
    }
    const rows = await this.prisma.cup.findMany({
      where: {
        sportLeagueSeasonId: slot.sportLeagueSeasonId,
        status: CupStatus.OPEN,
        cupDefinition: {
          OR: [
            { coverage: CupCoverage.ALL_SLOTS },
            { slots: { some: { sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId } } },
          ],
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CUP_SELECT,
    });
    return rows.map(toCup);
  }

  async findLeagueContest(contestId: string): Promise<LeagueCupContest | null> {
    const row = await this.prisma.contest.findUnique({ where: { id: contestId }, select: CUP_CONTEST_SELECT });
    return row === null ? null : toCupContests([row]).at(0) ?? null;
  }

  async findById(id: string): Promise<Cup | null> {
    const row = await this.prisma.cup.findUnique({ where: { id }, select: CUP_SELECT });
    return row === null ? null : toCup(row);
  }

  async findByLeagueSeason(leagueId: string, championshipYear: number): Promise<Cup[]> {
    const rows = await this.prisma.cup.findMany({
      where: { leagueId, sportLeagueSeason: { championshipYear } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CUP_SELECT,
    });
    return rows.map(toCup);
  }

  async findOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<Cup[]> {
    const rows = await this.prisma.cup.findMany({
      where: { leagueId, status: CupStatus.OPEN, sportLeagueSeason: { championshipYear } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CUP_SELECT,
    });
    return rows.map(toCup);
  }

  async findOpenByLeague(leagueId: string): Promise<Cup[]> {
    const rows = await this.prisma.cup.findMany({
      where: { leagueId, status: CupStatus.OPEN },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CUP_SELECT,
    });
    return rows.map(toCup);
  }

  async findOpenCupYears(leagueId: string): Promise<number[]> {
    // A cup is made with a contest it counts (#2036), so the Seasons with one of the league's open
    // cups and a listed contest are the seasons with an open cup to show.
    const rows = await this.prisma.sportLeagueSeason.findMany({
      where: { cups: { some: { leagueId, status: CupStatus.OPEN } }, contests: { some: { leagueId, status: { not: ContestStatus.DRAFT } } } },
      select: { championshipYear: true },
    });
    return [...new Set(rows.map((row) => row.championshipYear))].sort((left, right) => right - left);
  }

  async findContestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>): Promise<LeagueCupContest[]> {
    if (seasons.length === 0) {
      return [];
    }
    const rows = await this.prisma.contest.findMany({
      where: contestsOfSeasons(leagueId, seasons),
      select: CUP_CONTEST_SELECT,
    });
    return toCupContests(rows);
  }

  async findCountableContestsOfSeasons(leagueId: string, seasons: ReadonlyArray<Pick<CupKey, 'championshipYear' | 'sportLeagueId'>>): Promise<Array<Pick<LeagueCupContest, 'championshipYear' | 'sportLeagueId'> & { contest: CountableCupContest }>> {
    if (seasons.length === 0) {
      return [];
    }
    const rows = await this.prisma.contest.findMany({
      // `toCupContests` lists a contest once one of its covered slots has its event (the slot order
      // puts a slot with none last), so one with no event yet is left out here as it is there.
      where: { ...contestsOfSeasons(leagueId, seasons), seasonSlots: { some: { seasonSlot: { eventSlot: { isNot: null } } } } },
      select: COUNTABLE_CONTEST_SELECT,
    });
    return rows.map((row) => ({ ...row.sportLeagueSeason, contest: toCountable(row) }));
  }

  async findFinishes(contestIds: readonly string[]): Promise<CupContestFinish[]> {
    if (contestIds.length === 0) {
      return [];
    }
    return this.prisma.contestSquadFinish.findMany({
      where: { contestId: { in: [...contestIds] } },
      select: { contestId: true, squadId: true, place: true, tiedCount: true, rankedEntryCount: true },
    });
  }

  async crown(cupId: string, crowning: CupCrowningRecord): Promise<CupCrownResult> {
    return this.prisma.$transaction(async (tx): Promise<CupCrownResult> => {
      // The league and the teams its standings name first, by key share, before the cup (#3572):
      // a league's delete holds the league and then its teams, then takes its cups, so a crowning
      // and a delete take turns there (`architecture-rules.md` §5). A league a delete took first is
      // gone with its cup: nothing to crown. A team its standings name that a delete took first
      // (#3592) leaves them out of date: nothing written, and the caller works them out again.
      // With the cup, the four parts of its name as they read now (#3971), which the move copies
      // onto it so a crowned cup's pages read no Season, sports league or cup definition.
      const cup = await tx.cup.findUnique({
        where: { id: cupId },
        select: {
          leagueId: true,
          sportLeagueSeason: { select: { championshipYear: true } },
          sportLeague: { select: { name: true } },
          cupDefinition: { select: { nameKind: true, properName: true } },
        },
      });
      if (cup === null) return NOT_CROWNED;
      const held = await this.locks.leagueAndTeams(cup.leagueId, crowning.standings.map((standing) => standing.squadId));
      if (!held.league) return NOT_CROWNED;
      if (held.goneSquadIds.length > 0) return { status: 'standingsOutOfDate' };
      // Guarded on OPEN, so of two crownings racing only one writes.
      const moved = await moveCupStatus(tx, cupId, CROWN, {
        crownedAt: crowning.crownedAt,
        crownedPointsProfileId: crowning.pointsProfileId,
        crownedChampionshipYear: cup.sportLeagueSeason.championshipYear,
        crownedSportLeagueName: cup.sportLeague.name,
        crownedNameKind: cup.cupDefinition.nameKind,
        crownedProperName: cup.cupDefinition.properName,
      });
      if (!moved) return NOT_CROWNED;
      // The cup's whole record with the move (#3971): one multi-row insert per table, however many
      // squads and contests, so a crowned cup's pages never go back to its contests.
      const standings = await tx.cupStanding.createManyAndReturn({ data: crowning.standings.map((standing) => ({ ...standing, cupId })), select: { id: true, squadId: true } });
      const contests = await tx.cupContest.createManyAndReturn({
        data: crowning.contests.map(({ finishes: _finishes, ...contest }) => ({ ...contest, cupId })),
        select: { id: true, contestId: true },
      });
      const standingIdOf = new Map(standings.map((row) => [row.squadId, row.id]));
      const contestRowIdOf = new Map(contests.map((row) => [row.contestId, row.id]));
      const finishes = crowning.contests.flatMap((contest) => contest.finishes.map(({ squadId, ...finish }) => {
        const cupStandingId = standingIdOf.get(squadId);
        const cupContestId = contestRowIdOf.get(contest.contestId);
        // Every squad placed in a counted contest has a standing (`cupSquads`): a miss is a broken crowning, and nothing is written.
        if (cupStandingId === undefined || cupContestId === undefined) throw new Error(`Cup ${cupId}'s crowning names squad ${squadId} in contest ${contest.contestId} without a standing or a contest row.`);
        return { cupId, cupStandingId, cupContestId, ...finish };
      }));
      if (finishes.length > 0) await tx.cupStandingContest.createMany({ data: finishes });
      return { status: 'crowned', cup: toCup(await tx.cup.findUniqueOrThrow({ where: { id: cupId }, select: CUP_SELECT })) };
    });
  }
}

/**
 * The one writer of `Cup.status` besides the create (#3160): a declared move, while the cup still
 * has a status the move starts from, with the columns that go with it. Answers whether it moved.
 */
async function moveCupStatus(
  tx: RepositoryTransactionClient,
  cupId: string,
  move: CupStatusMove,
  riders: Required<Pick<Prisma.CupUncheckedUpdateManyInput, 'crownedAt' | 'crownedPointsProfileId' | 'crownedChampionshipYear' | 'crownedSportLeagueName' | 'crownedNameKind' | 'crownedProperName'>>,
): Promise<boolean> {
  const { count } = await tx.cup.updateMany({ where: { id: cupId, status: { in: [...move.from] } }, data: { status: move.to, ...riders } });
  return count === 1;
}
