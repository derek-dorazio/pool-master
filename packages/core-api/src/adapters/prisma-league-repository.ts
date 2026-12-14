/**
 * Prisma adapter for LeagueRepository port.
 */

import type { League as PrismaLeague, Prisma, PrismaClient } from '@prisma/client';
import type { LeagueCupSettings, LeagueDetails, LeagueRepository } from '@poolmaster/shared/db';
import type { League, LeaguePlan } from '@poolmaster/shared/domain';
import { LeagueMembershipStatus as MembershipStatus, LeaguePlanChangeReason, planOnGiftExtended } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import { lockContestRows } from './contest-row-lock';
import { deleteContestConfigurations } from './contest-configuration-delete';

/** A league created at the same moment as another with its code names the code it lost (#2869). */
const LEAGUE_UNIQUE_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_code'], key: UniqueKey.LEAGUE_CODE }];

export class PrismaLeagueRepository implements LeagueRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /** Remembered for the request (#1176): the gates, the handler and the services all ask for it. */
  async findById(id: string): Promise<League | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.league}${id}`, async () => {
      const row = await this.prisma.league.findUnique({
        where: { id },
      });
      return row ? mapToLeague(row) : null;
    });
  }

  async findByIds(ids: readonly string[]): Promise<League[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.league.findMany({ where: { id: { in: [...new Set(ids)] } } });
    return rows.map(mapToLeague);
  }

  async deleteLeagueCascade(id: string): Promise<void> {
    // The contests' row locks come first, the order a random draw takes them in (#646).
    const contests = await this.prisma.contest.findMany({ where: { leagueId: id }, select: { id: true } });
    await lockContestRows(this.prisma, contests.map((contest) => contest.id));
    await this.prisma.contestEntryPick.deleteMany({ where: { entry: { contest: { leagueId: id } } } });
    await this.prisma.contestEntry.deleteMany({ where: { contest: { leagueId: id } } });
    await deleteContestConfigurations(this.prisma, { contest: { leagueId: id } });
    await this.prisma.contest.deleteMany({ where: { leagueId: id } });
    await this.prisma.leagueInvitation.deleteMany({ where: { leagueId: id } });
    await this.prisma.squadOwnerInvitation.deleteMany({ where: { leagueId: id } });
    await this.prisma.squadMembership.deleteMany({ where: { leagueId: id } });
    await this.prisma.leagueMembership.deleteMany({ where: { leagueId: id } });
    await this.prisma.squad.deleteMany({ where: { leagueId: id } });
    await this.prisma.league.delete({ where: { id }, select: { id: true } });
  }

  async findByCode(code: string): Promise<League | null> {
    const row = await this.prisma.league.findUnique({
      where: { leagueCode: code },
    });
    return row ? mapToLeague(row) : null;
  }

  async findActive(): Promise<League[]> {
    const rows = await this.prisma.league.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(mapToLeague);
  }

  async findByUser(userId: string): Promise<League[]> {
    // One join, replacing the service-level findByUser's membership fetch plus a findById
    // per membership (#202). A join cannot produce the orphaned-membership case that
    // version had to log and skip, because it only returns leagues that exist.
    // ACTIVE only: a removed member keeps an INACTIVE row (so a re-invitation can restore it),
    // and that row must not keep the league in their list.
    const rows = await this.prisma.league.findMany({
      where: { memberships: { some: { userId, status: MembershipStatus.ACTIVE } } },
      // Newest first, as LeagueListResponse.leagues says; two made at the same moment in id order.
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map(mapToLeague);
  }

  async create(league: NewLeague): Promise<League> {
    return createLeagueRow(this.prisma, league);
  }

  async changePlan(
    leagueId: string,
    change: { fromPlan: LeaguePlan; toPlan: LeaguePlan; changedById: string },
  ): Promise<League | null> {
    return forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction(async (tx) => {
      // Only a league still on the from-plan moves, so the log never records a stale from-plan.
      const moved = await tx.league.updateMany({
        where: { id: leagueId, plan: change.fromPlan },
        data: { plan: change.toPlan },
      });
      if (moved.count === 0) {
        return null;
      }
      await tx.leaguePlanChange.create({
        data: { leagueId, fromPlan: change.fromPlan, toPlan: change.toPlan, changeReason: LeaguePlanChangeReason.CHOSEN, changedById: change.changedById },
      });
      return mapToLeague(await tx.league.findUniqueOrThrow({ where: { id: leagueId } }));
    }));
  }

  async extendPlanRenewal(
    leagueId: string,
    change: { renewsAt: Date; changedById: string; giftPlan: LeaguePlan },
  ): Promise<League | null> {
    // The league row is locked first, so a concurrent move waits rather than being logged with a
    // stale from-date. (The stored date has microseconds a JS Date lacks, so it can't be matched by value.)
    return forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction(async (tx) => {
      // poolmaster-allow-raw-sql: a row lock (SELECT … FOR UPDATE): Prisma has no row locks
      await tx.$queryRaw`SELECT id FROM "leagues" WHERE id = ${leagueId}::uuid FOR UPDATE`;
      const league = await tx.league.findUnique({ where: { id: leagueId } });
      if (!league) {
        return null;
      }
      // The gift plan comes back to a league below it (#2417), whatever moved it there, even when
      // its stored date is already later than the one asked for: that later date is kept.
      const restored = planOnGiftExtended(league.plan, change.giftPlan);
      const datesLater = change.renewsAt > league.planRenewsAt;
      if (!datesLater && restored === null) {
        return mapToLeague(league);
      }
      const moved = await tx.league.update({
        where: { id: leagueId },
        data: { ...(datesLater ? { planRenewsAt: change.renewsAt } : {}), ...(restored === null ? {} : { plan: restored }) },
      });
      if (datesLater) {
        await tx.leaguePlanRenewalChange.create({
          data: { leagueId, fromRenewsAt: league.planRenewsAt, toRenewsAt: change.renewsAt, changedById: change.changedById },
        });
      }
      if (restored !== null) {
        await tx.leaguePlanChange.create({
          data: { leagueId, fromPlan: league.plan, toPlan: restored, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: change.changedById },
        });
      }
      return mapToLeague(moved);
    }));
  }

  async extendRunningPlanRenewals(change: { renewsAt: Date; now: Date; changedById: string; giftPlan: LeaguePlan }): Promise<number> {
    // The running leagues' rows are locked first, in id order, so a concurrent move waits rather
    // than being logged with a stale from-date; the lock re-checks each row's date once it is free.
    return forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction(async (tx) => {
      // poolmaster-allow-raw-sql: a row lock (SELECT … FOR UPDATE): Prisma has no row locks
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "leagues"
        WHERE "plan_renews_at" > ${change.now} AND "plan_renews_at" < ${change.renewsAt}
          AND "plan" = ${change.giftPlan}::"PrismaLeaguePlan"
        ORDER BY id
        FOR UPDATE`;
      if (locked.length === 0) {
        return 0;
      }
      const leagues = await tx.league.findMany({
        where: { id: { in: locked.map((league) => league.id) } },
        select: { id: true, planRenewsAt: true },
      });
      await tx.league.updateMany({
        where: { id: { in: leagues.map((league) => league.id) } },
        data: { planRenewsAt: change.renewsAt },
      });
      await tx.leaguePlanRenewalChange.createMany({
        data: leagues.map((league) => ({
          leagueId: league.id,
          fromRenewsAt: league.planRenewsAt,
          toRenewsAt: change.renewsAt,
          changedById: change.changedById,
        })),
      });
      return leagues.length;
    }));
  }

  async findPlansEndingBetween(after: Date, through: Date, leagueIds?: readonly string[]): Promise<League[]> {
    const rows = await this.prisma.league.findMany({
      where: { isActive: true, plan: { not: 'FREE' }, planRenewsAt: { gt: after, lte: through }, ...(leagueIds === undefined ? {} : { id: { in: [...leagueIds] } }) },
      orderBy: [{ planRenewsAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapToLeague);
  }

  async moveEndedPlansToFree(now: Date): Promise<Array<{ leagueId: string; fromPlan: LeaguePlan }>> {
    // The ended leagues' rows are locked first, in id order, so a concurrent plan change or
    // extension waits; the lock re-checks each row, so one extended meanwhile is left alone.
    return forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction(async (tx) => {
      // poolmaster-allow-raw-sql: a row lock (SELECT … FOR UPDATE): Prisma has no row locks
      const ended = await tx.$queryRaw<Array<{ id: string; plan: LeaguePlan }>>`
        SELECT id, plan FROM "leagues"
        WHERE "plan_renews_at" <= ${now} AND plan <> 'FREE'
        ORDER BY id
        FOR UPDATE`;
      if (ended.length === 0) {
        return [];
      }
      await tx.league.updateMany({ where: { id: { in: ended.map((league) => league.id) } }, data: { plan: 'FREE' } });
      await tx.leaguePlanChange.createMany({
        // Stamped with the sweep's own time, the one the leagues were picked by.
        data: ended.map((league) => ({ leagueId: league.id, fromPlan: league.plan, toPlan: 'FREE' as const, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null, changedAt: now })),
      });
      return ended.map((league) => ({ leagueId: league.id, fromPlan: league.plan }));
    }));
  }

  async replaceDetails(id: string, details: LeagueDetails): Promise<League> {
    return this.written(id, { name: details.name, description: details.description, iconKey: details.iconKey });
  }

  async inactivate(id: string): Promise<League> {
    return this.written(id, { isActive: false });
  }

  async activate(id: string): Promise<League> {
    return this.written(id, { isActive: true });
  }

  private async written(id: string, data: Prisma.LeagueUncheckedUpdateManyInput): Promise<League> {
    return mapToLeague(await forgettingReads(ReadMemoKey.league, () => this.prisma.league.update({ where: { id }, data })));
  }

}

function mapToLeague(row: PrismaLeague): League {
  return {
    id: row.id,
    leagueCode: row.leagueCode,
    name: row.name,
    description: row.description ?? undefined,
    isActive: row.isActive,
    iconKey: row.iconKey,
    cupName: row.cupName,
    platformPointsProfileId: row.platformPointsProfileId,
    platformChampionshipProfileId: row.platformChampionshipProfileId,
    hallOfLameVisible: row.hallOfLameVisible,
    plan: row.plan,
    planRenewsAt: row.planRenewsAt,
    eventEmailDelivery: row.eventEmailDelivery,
    championshipSwitch: row.championshipSwitch,
    cupsSwitch: row.cupsSwitch,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

type NewLeague = Parameters<LeagueRepository['create']>[0];

/** Writes a new league, on the client or inside a transaction (#2405: league creation's own). */
/** A league's cup settings replaced, on the client given: the repository's, or a transaction's (#2035). */
export async function replaceLeagueCupSettingsRow(client: PrismaClient | Prisma.TransactionClient, id: string, settings: LeagueCupSettings): Promise<League> {
  const row = await client.league.update({
    where: { id },
    data: {
      cupName: settings.cupName,
      platformPointsProfileId: settings.platformPointsProfileId,
      platformChampionshipProfileId: settings.platformChampionshipProfileId,
      hallOfLameVisible: settings.hallOfLameVisible,
    },
  });
  return mapToLeague(row);
}

export async function createLeagueRow(client: PrismaClient | Prisma.TransactionClient, league: NewLeague): Promise<League> {
  const row = await refusingTakenKeys(LEAGUE_UNIQUE_KEYS, () => client.league.create({
    data: {
      leagueCode: league.leagueCode,
      name: league.name,
      description: league.description ?? null,
      isActive: league.isActive,
      iconKey: league.iconKey,
      cupName: league.cupName,
    },
  }));
  return mapToLeague(row);
}
