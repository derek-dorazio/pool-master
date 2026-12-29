/**
 * Prisma adapter for SportLeagueStructureReader (#1865, #3994): one league's definitions and Seasons
 * for its admin pages, each in a fixed number of reads however many slots and Seasons it has.
 */
import type { ConferenceRow, LeagueSeasonRows, PageSeasonSlotRow, PhaseDefinitionRow, PositionRow, SlotDefinitionRow, SportLeagueStructureReader, SyncMappingRef } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';
import { SEASON_SLOT_SELECT, toSeasonSlot } from './season-slot-select';

const SLOT_SELECT = {
  id: true, sportLeagueCompetitionId: true, key: true, slotKind: true, weekNumber: true, name: true, awardsTrophy: true, squaresEligible: true, isNeutralSite: true,
  seriesFormat: true, seriesGames: true, pairing: true, matchFormat: true, canEndTied: true, periodUnit: true, periodCount: true,
} as const;

/** The rows by the id `keyOf` reads, in the order given. */
function groupedBy<Row>(rows: readonly Row[], keyOf: (row: Row) => string): ReadonlyMap<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group === undefined) groups.set(keyOf(row), [row]);
    else group.push(row);
  }
  return groups;
}

export class PrismaSportLeagueStructureReader implements SportLeagueStructureReader {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>) {}

  async findStructure(sportLeagueId: string): Promise<PhaseDefinitionRow[] | null> {
    const [league, phases, competitions, slots] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { id: true } }),
      this.prisma.sportLeaguePhase.findMany({ where: { sportLeagueId }, select: { id: true, phase: true, isSynced: true } }),
      this.prisma.sportLeagueCompetition.findMany({ where: { sportLeagueId }, select: { id: true, sportLeaguePhaseId: true, code: true, orderIndex: true, conferenceId: true, eventGrouping: true, fieldSource: true } }),
      this.prisma.sportLeagueCompetitionSlot.findMany({ where: { sportLeagueId }, select: SLOT_SELECT }),
    ]);
    if (league === null) return null;
    const slotsOf = groupedBy(slots, (slot) => slot.sportLeagueCompetitionId);
    const competitionsOf = groupedBy(competitions, (competition) => competition.sportLeaguePhaseId);
    return phases.map((phase) => ({
      ...phase,
      competitions: (competitionsOf.get(phase.id) ?? []).map(({ sportLeaguePhaseId: _phaseId, ...competition }) => ({
        ...competition,
        slots: (slotsOf.get(competition.id) ?? []).map(({ sportLeagueCompetitionId: _competitionId, ...slot }): SlotDefinitionRow => slot),
      })),
    }));
  }

  async findSeasons(sportLeagueId: string): Promise<LeagueSeasonRows | null> {
    const [league, seasons, phases, competitions, slots] = await Promise.all([
      this.prisma.sportLeague.findUnique({ where: { id: sportLeagueId }, select: { currentSeasonId: true } }),
      this.prisma.sportLeagueSeason.findMany({
        where: { sportLeagueId },
        select: {
          id: true, sportLeagueId: true, name: true, championshipYear: true, startsAt: true, endsAt: true, scheduleState: true,
          providerMappings: { select: { id: true, sportLeagueProviderMappingId: true, providerSeasonId: true, sportLeagueProviderMapping: { select: { providerLeagueId: true } } } },
        },
      }),
      this.prisma.sportLeagueSeasonPhase.findMany({
        where: { sportLeagueId },
        select: { id: true, sportLeagueSeasonId: true, sportLeaguePhaseId: true, status: true, phase: { select: { phase: true, isSynced: true } } },
      }),
      this.prisma.sportLeagueSeasonCompetition.findMany({
        where: { sportLeagueId },
        select: {
          id: true, sportLeagueSeasonId: true, sportLeagueCompetitionId: true, status: true, championParticipantId: true,
          competition: { select: { sportLeaguePhaseId: true, code: true, orderIndex: true } },
        },
      }),
      this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueId }, select: { ...SEASON_SLOT_SELECT, sportLeagueSeasonCompetitionId: true } }),
    ]);
    if (league === null) return null;
    // The slots' bracket seats (#2053), counted in one grouped read by the slots' own ids.
    const seatGroups = slots.length === 0 ? [] : await this.prisma.sportLeagueSeasonCompetitionSlotBracketSeat.groupBy({
      by: ['sportLeagueSeasonCompetitionSlotId'],
      where: { sportLeagueSeasonCompetitionSlotId: { in: slots.map((slot) => slot.id) } },
      _count: { _all: true },
    });
    const seatCountOf = new Map(seatGroups.map((group) => [group.sportLeagueSeasonCompetitionSlotId, group._count._all]));
    const slotsOf = groupedBy(slots, (slot) => slot.sportLeagueSeasonCompetitionId);
    const competitionsOf = groupedBy(competitions, (row) => `${row.sportLeagueSeasonId}/${row.competition.sportLeaguePhaseId}`);
    const phasesOf = groupedBy(phases, (phase) => phase.sportLeagueSeasonId);
    return {
      currentSeasonId: league.currentSeasonId,
      seasons: seasons.map(({ providerMappings, ...season }) => ({
        ...season,
        providerIds: providerMappings.map(({ sportLeagueProviderMapping, ...at }) => ({ ...at, providerLeagueId: sportLeagueProviderMapping.providerLeagueId })),
        phases: (phasesOf.get(season.id) ?? []).map((phase) => ({
          id: phase.id,
          ...phase.phase,
          status: phase.status,
          competitions: (competitionsOf.get(`${season.id}/${phase.sportLeaguePhaseId}`) ?? []).map((row) => ({
            id: row.id,
            sportLeagueCompetitionId: row.sportLeagueCompetitionId,
            code: row.competition.code,
            orderIndex: row.competition.orderIndex,
            status: row.status,
            championParticipantId: row.championParticipantId,
            slots: (slotsOf.get(row.id) ?? []).map(({ sportLeagueSeasonCompetitionId: _competitionId, ...slot }): PageSeasonSlotRow => ({ ...toSeasonSlot(slot), bracketSeatCount: seatCountOf.get(slot.id) ?? 0 })),
          })),
        })),
      })),
    };
  }

  async findPositions(sportLeagueId: string): Promise<PositionRow[] | null> {
    const league = await this.prisma.sportLeague.findUnique({
      relationLoadStrategy: 'join',
      where: { id: sportLeagueId },
      select: { positions: { select: { id: true, code: true, displayOrder: true, isFieldEligible: true }, orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }] } },
    });
    return league === null ? null : league.positions;
  }

  async findConferences(sportLeagueId: string): Promise<ConferenceRow[] | null> {
    const columns = { id: true, code: true, name: true, description: true, displayOrder: true } as const;
    const orderBy = [{ displayOrder: 'asc' as const }, { code: 'asc' as const }];
    const league = await this.prisma.sportLeague.findUnique({
      relationLoadStrategy: 'join',
      where: { id: sportLeagueId },
      select: { conferences: { select: { ...columns, divisions: { select: columns, orderBy } }, orderBy } },
    });
    return league === null ? null : league.conferences;
  }

  async findMappings(sportLeagueId: string): Promise<SyncMappingRef[]> {
    return this.prisma.sportLeagueProviderMapping.findMany({ where: { sportLeagueId }, select: { id: true, providerLeagueId: true } });
  }
}
