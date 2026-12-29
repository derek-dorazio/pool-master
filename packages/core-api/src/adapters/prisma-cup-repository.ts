/**
 * Prisma adapter for the CupRepository port (#841).
 */

import type { Prisma } from '@prisma/client';
import type { CupCountingRule, CupCrownResult, CupCrowningRecord, CupKey, CupRepository } from '@poolmaster/shared/db';
import { CUP_INITIAL_STATUS, CupCoverage, CupStatus, type Cup, type CupDefinition, type CupStatusMove } from '@poolmaster/shared/domain';
import type { ClientFor, TransactionClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';

/** A commissioner's crowning: an OPEN cup is crowned. */
const CROWN: CupStatusMove<typeof CupStatus.CROWNED> = { from: [CupStatus.OPEN], to: CupStatus.CROWNED };

const CUP_SELECT = {
  id: true,
  leagueId: true,
  sportLeagueId: true,
  sportLeagueSeasonId: true,
  cupDefinitionId: true,
  status: true,
  crownedAt: true,
  createdAt: true,
} as const;

const CUP_DEFINITION_SELECT = {
  id: true,
  sportLeagueId: true,
  key: true,
  coverage: true,
  nameKind: true,
  properName: true,
  slots: { select: { sportLeagueCompetitionSlotId: true } },
  contestTypes: { select: { contestType: true } },
} as const satisfies Prisma.SportLeagueCupDefinitionSelect;

/** Oldest first. */
const CREATED_ORDER = [{ createdAt: 'asc' }, { id: 'asc' }] as const satisfies Prisma.CupFindManyArgs['orderBy'];

/** A Season's or a page's definitions in one order: by sports league, then key. */
const DEFINITION_ORDER = [{ sportLeagueId: 'asc' }, { key: 'asc' }] as const satisfies Prisma.SportLeagueCupDefinitionFindManyArgs['orderBy'];

/** The open all-slots cups, of every league, on one Season (#2644): what its schedule stated complete can crown. */
function openAllSlotsCupsOf(sportLeagueSeasonId: string) {
  return { sportLeagueSeasonId, status: CupStatus.OPEN, cupDefinition: { coverage: CupCoverage.ALL_SLOTS } } as const satisfies Prisma.CupWhereInput;
}

function toCupDefinition({ slots, contestTypes, ...row }: Prisma.SportLeagueCupDefinitionGetPayload<{ select: typeof CUP_DEFINITION_SELECT }>): CupDefinition {
  return {
    ...row,
    slotDefinitionIds: slots.map((slot) => slot.sportLeagueCompetitionSlotId),
    contestTypes: contestTypes.map((type) => type.contestType),
  };
}

const NOT_CROWNED = { status: 'notCrowned' } as const satisfies CupCrownResult;

export class PrismaCupRepository implements CupRepository {
  constructor(private readonly prisma: ClientFor<'cups'>, private readonly locks: Pick<RowLocks, 'leagueAndTeams'>) {}

  async countOfSportLeague(sportLeagueId: string): Promise<number> {
    return this.prisma.cup.count({ where: { sportLeagueId } });
  }

  async ensure(key: CupKey): Promise<Cup> {
    // A cup is keyed by its Season (#2014) and its definition (#2036).
    return this.prisma.cup.upsert({
      where: { leagueId_sportLeagueSeasonId_cupDefinitionId: { leagueId: key.leagueId, sportLeagueSeasonId: key.sportLeagueSeasonId, cupDefinitionId: key.cupDefinitionId } },
      create: { ...key, status: CUP_INITIAL_STATUS },
      update: {},
      select: CUP_SELECT,
    });
  }

  async findDefinitions(ids: readonly string[]): Promise<CupDefinition[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.sportLeagueCupDefinition.findMany({ where: { id: { in: [...new Set(ids)] } }, orderBy: [...DEFINITION_ORDER], select: CUP_DEFINITION_SELECT });
    return rows.map(toCupDefinition);
  }

  async findDefinitionsOfSeason(sportLeagueSeasonId: string): Promise<CupDefinition[]> {
    const rows = await this.prisma.sportLeagueCupDefinition.findMany({ where: { sportLeague: { seasons: { some: { id: sportLeagueSeasonId } } } }, orderBy: [...DEFINITION_ORDER], select: CUP_DEFINITION_SELECT });
    return rows.map(toCupDefinition);
  }

  async findCountingRules(leagueId: string, championshipYears: readonly number[]): Promise<CupCountingRule[]> {
    if (championshipYears.length === 0) return [];
    const rows = await this.prisma.cup.findMany({
      where: { leagueId, sportLeagueSeason: { championshipYear: { in: [...championshipYears] } } },
      select: { sportLeagueSeasonId: true, cupDefinition: { select: CUP_DEFINITION_SELECT } },
    });
    return rows.map(({ sportLeagueSeasonId, cupDefinition }) => ({ sportLeagueSeasonId, definition: toCupDefinition(cupDefinition) }));
  }

  async findOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<Cup[]> {
    return this.prisma.cup.findMany({ where: openAllSlotsCupsOf(sportLeagueSeasonId), orderBy: [...CREATED_ORDER], select: CUP_SELECT });
  }

  async countOpenAllSlotsCupsOfSeason(sportLeagueSeasonId: string): Promise<number> {
    return this.prisma.cup.count({ where: openAllSlotsCupsOf(sportLeagueSeasonId) });
  }

  async countOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<number> {
    return this.prisma.cup.count({ where: { leagueId, status: CupStatus.OPEN, sportLeagueSeason: { championshipYear } } });
  }

  async findOpenCupsCoveringSlot(seasonSlotId: string): Promise<Cup[]> {
    return this.prisma.cup.findMany({
      where: {
        sportLeagueSeason: { slots: { some: { id: seasonSlotId } } },
        status: CupStatus.OPEN,
        cupDefinition: {
          OR: [
            { coverage: CupCoverage.ALL_SLOTS },
            { slots: { some: { slotDefinition: { seasonSlots: { some: { id: seasonSlotId } } } } } },
          ],
        },
      },
      orderBy: [...CREATED_ORDER],
      select: CUP_SELECT,
    });
  }

  async findById(id: string): Promise<Cup | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.cup}${id}`, async () => this.prisma.cup.findUnique({ where: { id }, select: CUP_SELECT }));
  }

  async findByLeagueSeason(leagueId: string, sportLeagueSeasonId: string): Promise<Cup[]> {
    return this.prisma.cup.findMany({ where: { leagueId, sportLeagueSeasonId }, orderBy: [...CREATED_ORDER], select: CUP_SELECT });
  }

  async findOpenByLeagueYear(leagueId: string, championshipYear: number): Promise<Cup[]> {
    return this.prisma.cup.findMany({ where: { leagueId, status: CupStatus.OPEN, sportLeagueSeason: { championshipYear } }, orderBy: [...CREATED_ORDER], select: CUP_SELECT });
  }

  async findOpenByLeague(leagueId: string): Promise<Cup[]> {
    return this.prisma.cup.findMany({ where: { leagueId, status: CupStatus.OPEN }, orderBy: [...CREATED_ORDER], select: CUP_SELECT });
  }

  async countSavedStandingsOfSquad(squadId: string): Promise<number> {
    return this.prisma.cupStanding.count({ where: { squadId } });
  }

  async deleteAllOfLeague(leagueId: string): Promise<void> {
    await this.prisma.cup.deleteMany({ where: { leagueId } });
  }

  async crown(cupId: string, crowning: CupCrowningRecord): Promise<CupCrownResult> {
    return forgettingReads(ReadMemoKey.cup, () => this.prisma.$transaction(async (tx): Promise<CupCrownResult> => {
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
        crownedChampionshipYear: crowning.championshipYear,
        crownedSportLeagueName: crowning.sportLeagueName,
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
      return { status: 'crowned', cup: await tx.cup.findUniqueOrThrow({ where: { id: cupId }, select: CUP_SELECT }) };
    }));
  }
}

/**
 * The one writer of `Cup.status` besides the create (#3160): a declared move, while the cup still
 * has a status the move starts from, with the columns that go with it. Answers whether it moved.
 */
async function moveCupStatus(
  tx: TransactionClientFor<'cups'>,
  cupId: string,
  move: CupStatusMove,
  riders: Required<Pick<Prisma.CupUncheckedUpdateManyInput, 'crownedAt' | 'crownedPointsProfileId' | 'crownedChampionshipYear' | 'crownedSportLeagueName' | 'crownedNameKind' | 'crownedProperName'>>,
): Promise<boolean> {
  const { count } = await tx.cup.updateMany({ where: { id: cupId, status: { in: [...move.from] } }, data: { status: move.to, ...riders } });
  return count === 1;
}
