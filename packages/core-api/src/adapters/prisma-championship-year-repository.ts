/**
 * Prisma adapter for the ChampionshipYearRepository port (#2666): the global championship years,
 * their status and whether a year still takes changes.
 */

import type { Prisma } from '@prisma/client';
import type { ChampionshipYearPlace, ChampionshipYearRepository, ChampionshipYearRow } from '@poolmaster/shared/db';
import { CHAMPIONSHIP_YEAR_INITIAL_STATUS, ChampionshipYearStatus, type ChampionshipYearStatusMove, FROZEN_CHAMPIONSHIP_YEAR_STATUSES } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/** The year check's first move (#4017): an OPEN year's leagues begin to close it. */
const START_CLOSING: ChampionshipYearStatusMove<typeof ChampionshipYearStatus.CLOSING> = { from: [ChampionshipYearStatus.OPEN], to: ChampionshipYearStatus.CLOSING };

/** The year check's last move: a year every league has closed is settled. */
const SETTLE: ChampionshipYearStatusMove<typeof ChampionshipYearStatus.SETTLED> = { from: [ChampionshipYearStatus.CLOSING], to: ChampionshipYearStatus.SETTLED };

/**
 * Creates the championship year's row, OPEN, unless it has one (#2666, #3160): the season
 * repository calls it with the first Season that names the year, in the same transaction. This
 * file is the one writer of `ChampionshipYear` rows.
 */
export function ensureChampionshipYear(db: RepositoryClient | RepositoryTransactionClient, year: number): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.championshipYear.createMany({ data: [{ id: year, status: CHAMPIONSHIP_YEAR_INITIAL_STATUS }], skipDuplicates: true });
}

export class PrismaChampionshipYearRepository implements ChampionshipYearRepository {
  constructor(private readonly prisma: ClientFor<'championship'>) {}

  async findAll(): Promise<ChampionshipYearRow[]> {
    const rows = await this.prisma.championshipYear.findMany({ select: { id: true, status: true, settledAt: true }, orderBy: { id: 'desc' } });
    return rows.map((row) => ({ year: row.id, status: row.status, settledAt: row.settledAt }));
  }

  async isFrozen(place: ChampionshipYearPlace): Promise<boolean> {
    // One statement, as every admin write and feed step asks it: the place's year, only when frozen.
    const status = { in: [...FROZEN_CHAMPIONSHIP_YEAR_STATUSES] };
    if ('sportEventId' in place) {
      return (await this.prisma.championshipYear.findFirst({ where: { status, seasons: { some: { sportEvents: { some: { id: place.sportEventId } } } } }, select: { id: true } })) !== null;
    }
    if ('seasonSlotId' in place) {
      return (await this.prisma.championshipYear.findFirst({ where: { status, seasons: { some: { slots: { some: { id: place.seasonSlotId } } } } }, select: { id: true } })) !== null;
    }
    return (await this.prisma.championshipYear.findFirst({ where: { status, seasons: { some: { id: place.sportLeagueSeasonId } } }, select: { id: true } })) !== null;
  }

  async findUnsettledYears(): Promise<number[]> {
    const rows = await this.prisma.championshipYear.findMany({
      where: { status: { not: ChampionshipYearStatus.SETTLED } },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async startClosing(year: number): Promise<boolean> {
    return this.moveStatus(year, START_CLOSING, {});
  }

  async settle(year: number, settledAt: Date): Promise<boolean> {
    return this.moveStatus(year, SETTLE, { settledAt });
  }

  /**
   * The one writer of `ChampionshipYear.status` (#3160): a declared move, while the year still has
   * a status the move starts from, with the columns that go with it. Answers whether it moved.
   */
  private async moveStatus(year: number, move: ChampionshipYearStatusMove, riders: { settledAt?: Date }): Promise<boolean> {
    const { count } = await this.prisma.championshipYear.updateMany({
      where: { id: year, status: { in: [...move.from] } },
      data: { status: move.to, ...riders },
    });
    return count === 1;
  }
}
