/**
 * Prisma adapter for the contests on one sport event (#1889): one read of the contests covering
 * its slots (#2014) with each contest's template, and one count of their entries grouped by
 * contest, however many there are. The count filters by contest id, so it reads only those
 * contests' entries; a nested `_count` would group every entry in the table.
 */
import type { EventSetupCounts, SportEventContestReader, SportEventContestRow } from '@poolmaster/shared/db';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, TierSetKind, tierSetContestTypes } from '@poolmaster/shared/domain';
import { coversEventWhere } from './prisma-contest-repository';
import type { ClientFor } from '../composition/model-owners';

export class PrismaSportEventContestReader implements SportEventContestReader {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async findContests(sportEventId: string): Promise<SportEventContestRow[]> {
    const rows = await this.prisma.contest.findMany({
      where: coversEventWhere(sportEventId),
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        status: true,
        createdAt: true,
        leagueId: true,
        configuration: { select: { template: { select: { id: true, name: true } } } },
      },
    });
    const contestIds = rows.map((contest) => contest.id);
    const counts = contestIds.length
      ? await this.prisma.contestEntry.groupBy({ by: ['contestId'], where: { contestId: { in: contestIds } }, _count: { _all: true } })
      : [];
    const entryCounts = new Map(counts.map((row) => [row.contestId, row._count._all]));
    return rows.map((contest) => ({
      id: contest.id,
      name: contest.name,
      status: contest.status,
      leagueId: contest.leagueId,
      contestTemplate: contest.configuration?.template ?? null,
      entryCount: entryCounts.get(contest.id) ?? 0,
      createdAt: contest.createdAt,
    }));
  }

  async findSlotsUnderContest(seasonSlotIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (seasonSlotIds.length === 0) return new Set();
    const rows = await this.prisma.contestSeasonSlot.findMany({
      // Through the Season slot, whose key gives the Season its foreign key's index leads on.
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } }, contest: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } } },
      select: { sportLeagueSeasonCompetitionSlotId: true },
      distinct: ['sportLeagueSeasonCompetitionSlotId'],
    });
    return new Set(rows.map((row) => row.sportLeagueSeasonCompetitionSlotId));
  }

  async findSlotsOfContestsCovering(seasonSlotIds: readonly string[]): Promise<Array<{ contestId: string; seasonSlotIds: string[] }>> {
    if (seasonSlotIds.length === 0) return [];
    const contests = await this.prisma.contest.findMany({
      where: { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] }, seasonSlots: { some: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } } } },
      select: { id: true, seasonSlots: { select: { sportLeagueSeasonCompetitionSlotId: true } } },
      orderBy: { id: 'asc' },
    });
    return contests.map((contest) => ({ contestId: contest.id, seasonSlotIds: contest.seasonSlots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId) }));
  }

  async countAllOnEvent(sportEventId: string): Promise<number> {
    return this.prisma.contest.count({ where: coversEventWhere(sportEventId) });
  }

  async findContestIdsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const bySlot = new Map<string, string[]>();
    if (seasonSlotIds.length === 0) return bySlot;
    const rows = await this.prisma.contestSeasonSlot.findMany({
      // Through the Season slot, whose key gives the Season its foreign key's index leads on.
      where: { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } },
      select: { contestId: true, sportLeagueSeasonCompetitionSlotId: true },
    });
    for (const { contestId, sportLeagueSeasonCompetitionSlotId: slotId } of rows) bySlot.set(slotId, [...(bySlot.get(slotId) ?? []), contestId]);
    return bySlot;
  }

  async countPicksOfRow(sportEventParticipantId: string): Promise<number> {
    return this.prisma.contestEntryPick.count({ where: { sportEventParticipantId } });
  }

  async findPickedRowIds(sportEventParticipantIds: readonly string[]): Promise<string[]> {
    if (sportEventParticipantIds.length === 0) return [];
    const rows = await this.prisma.contestEntryPick.findMany({ where: { sportEventParticipantId: { in: [...sportEventParticipantIds] } }, distinct: ['sportEventParticipantId'], select: { sportEventParticipantId: true } });
    return rows.map((row) => row.sportEventParticipantId);
  }

  async countSetups({ sportLeagueId, slotDefinitionIds }: { sportLeagueId: string; slotDefinitionIds: readonly string[] }): Promise<EventSetupCounts> {
    const setups = await this.prisma.contestConfigTemplate.findMany({
      where: { active: true, sportLeagueId },
      select: { contestType: true, _count: { select: { slots: { where: { sportLeagueCompetitionSlotId: { in: [...slotDefinitionIds] } } } } } },
    });
    // Those that pick from its tiers or under its price cap: tiered and budget, over one of its slots.
    const rosterTypes: readonly string[] = tierSetContestTypes(TierSetKind.FIELD);
    return { contestSetupCount: setups.length, rosterSetupCount: setups.filter((setup) => rosterTypes.includes(setup.contestType) && setup._count.slots > 0).length };
  }
}
