/**
 * Prisma adapter for LeagueRepository port.
 */

import type { League as PrismaLeague, Prisma } from '@prisma/client';
import type { LeagueCupSettings, LeagueDetails, LeagueRepository } from '@poolmaster/shared/db';
import { LEAGUE_INITIAL_STATUS, LeagueMembershipStatus as MembershipStatus, LeaguePlanChangeReason, LeagueStatus, planOnGiftExtended, type League, type LeaguePlan, type LeagueStatusMove } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import { deleteContestConfigurations } from './contest-configuration-delete';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';
import type { WithoutStatus } from './without-status';

/** A league created at the same moment as another with its code names the code it lost (#2869). */
const LEAGUE_UNIQUE_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_code'], key: UniqueKey.LEAGUE_CODE }];

/** An active league not on Free whose renewal date is after `after` and at or before `through`. */
function planEndingBetween(after: Date, through: Date) {
  return { status: LeagueStatus.ACTIVE, plan: { not: 'FREE' }, planRenewsAt: { gt: after, lte: through } } satisfies Prisma.LeagueWhereInput;
}

export class PrismaLeagueRepository implements LeagueRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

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

  async deleteLeagueCascade(id: string): Promise<boolean> {
    // The league's row first, and its status read behind it: an activation that committed first
    // is seen, and one that comes after waits for the delete (#3024). Then the contests' row locks,
    // the order a random draw takes them in (#646): league, team, contest (architecture-rules §5).
    // The teams' rows `FOR UPDATE` in id order before the contests (#3556): the team deletes below
    // take them anyway, and a settlement holds its teams' key shares before its contest, so taking
    // the teams after the contests could deadlock with one.
    if (await this.locks.league(id) !== LeagueStatus.INACTIVE) return false;
    const squads = await this.prisma.squad.findMany({ where: { leagueId: id }, select: { id: true }, orderBy: { id: 'asc' } });
    for (const squad of squads) {
      await this.locks.squadForDelete(squad.id);
    }
    const contests = await this.prisma.contest.findMany({ where: { leagueId: id }, select: { id: true } });
    await this.locks.contests(contests.map((contest) => contest.id));
    await this.prisma.contestEntryPick.deleteMany({ where: { entry: { contest: { leagueId: id } } } });
    await this.prisma.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { contest: { leagueId: id } } } });
    await this.prisma.contestEntry.deleteMany({ where: { contest: { leagueId: id } } });
    await deleteContestConfigurations(this.prisma, { contest: { leagueId: id } });
    await this.prisma.contest.deleteMany({ where: { leagueId: id } });
    await this.prisma.leagueInvitation.deleteMany({ where: { leagueId: id } });
    await this.prisma.squadOwnerInvitation.deleteMany({ where: { leagueId: id } });
    await this.prisma.squadMembership.deleteMany({ where: { leagueId: id } });
    await this.prisma.leagueMembership.deleteMany({ where: { leagueId: id } });
    // The league's saved history, its closed years and its cups, before its teams: a saved standing
    // or finish keeps its team (#4017), and only the whole league's delete takes both.
    await this.prisma.leagueChampionshipYear.deleteMany({ where: { leagueId: id } });
    await this.prisma.cup.deleteMany({ where: { leagueId: id } });
    await this.prisma.squad.deleteMany({ where: { leagueId: id } });
    await forgettingReads(ReadMemoKey.league, () => this.prisma.league.delete({ where: { id }, select: { id: true } }));
    return true;
  }

  async lockForYearClose(id: string): Promise<boolean> {
    return await this.locks.league(id) !== null;
  }

  async findByCode(code: string): Promise<League | null> {
    const row = await this.prisma.league.findUnique({
      where: { leagueCode: code },
    });
    return row ? mapToLeague(row) : null;
  }

  async findPage(afterLeagueId: string | null, limit: number): Promise<League[]> {
    const rows = await this.prisma.league.findMany({
      // Every status: a filter on status would walk the key past every row it drops, so the reader
      // keeps the active ones itself, and the walk stops at the limit.
      where: afterLeagueId === null ? {} : { id: { gt: afterLeagueId } },
      // By id, on the primary key: the next page starts after the last id, never at an offset.
      orderBy: { id: 'asc' },
      take: limit,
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
    // A league read by its code before it existed must not be remembered as missing.
    return forgettingReads(ReadMemoKey.league, async () => {
      const row = await refusingTakenKeys(LEAGUE_UNIQUE_KEYS, () => this.prisma.league.create({
        data: {
          leagueCode: league.leagueCode,
          name: league.name,
          description: league.description ?? null,
          status: LEAGUE_INITIAL_STATUS,
          iconKey: league.iconKey,
          cupName: league.cupName,
        },
      }));
      return mapToLeague(row);
    });
  }

  async replaceCupSettings(id: string, settings: LeagueCupSettings): Promise<League> {
    const row = await forgettingReads(ReadMemoKey.league, () => this.prisma.league.update({
      where: { id },
      data: {
        cupName: settings.cupName,
        platformPointsProfileId: settings.platformPointsProfileId,
        platformChampionshipProfileId: settings.platformChampionshipProfileId,
        hallOfLameVisible: settings.hallOfLameVisible,
      },
    }));
    return mapToLeague(row);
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
      await this.locks.league(leagueId);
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
      const locked = await this.locks.leaguesRenewingBetween(change.giftPlan, change.now, change.renewsAt);
      if (locked.length === 0) {
        return 0;
      }
      const leagues = await tx.league.findMany({
        where: { id: { in: locked } },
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

  async findPlansEndingBetween(after: Date, through: Date): Promise<League[]> {
    const rows = await this.prisma.league.findMany({
      where: planEndingBetween(after, through),
      orderBy: [{ planRenewsAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapToLeague);
  }

  async findWithPlanEndingBetween(id: string, after: Date, through: Date): Promise<League | null> {
    const row = await this.prisma.league.findUnique({ where: { id, ...planEndingBetween(after, through) } });
    return row === null ? null : mapToLeague(row);
  }

  /** Ended means what `RowLocks.leaguesWithEndedPlans` locks: a paid plan renewed at or before `now`. */
  async hasEndedPlans(now: Date): Promise<boolean> {
    const ended = await this.prisma.league.findFirst({ where: { plan: { not: 'FREE' }, planRenewsAt: { lte: now } }, select: { id: true } });
    return ended !== null;
  }

  async moveEndedPlansToFree(now: Date): Promise<Array<{ leagueId: string; fromPlan: LeaguePlan }>> {
    // The ended leagues' rows are locked first, in id order, so a concurrent plan change or
    // extension waits; the lock re-checks each row, so one extended meanwhile is left alone.
    return forgettingReads(ReadMemoKey.league, () => this.prisma.$transaction(async (tx) => {
      const ended = await this.locks.leaguesWithEndedPlans(now);
      if (ended.length === 0) {
        return [];
      }
      await tx.league.updateMany({ where: { id: { in: ended.map((league) => league.id) } }, data: { plan: 'FREE' } });
      await tx.leaguePlanChange.createMany({
        // Stamped with the job's own time, the one the leagues were picked by.
        data: ended.map((league) => ({ leagueId: league.id, fromPlan: league.plan, toPlan: 'FREE' as const, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null, changedAt: now })),
      });
      return ended.map((league) => ({ leagueId: league.id, fromPlan: league.plan }));
    }));
  }

  async replaceDetails(id: string, details: LeagueDetails): Promise<League> {
    return this.written(id, { name: details.name, description: details.description, iconKey: details.iconKey });
  }

  async inactivate(id: string): Promise<League | null> {
    return this.moveStatus(id, { from: [LeagueStatus.ACTIVE], to: LeagueStatus.INACTIVE });
  }

  async activate(id: string): Promise<League | null> {
    return this.moveStatus(id, { from: [LeagueStatus.INACTIVE], to: LeagueStatus.ACTIVE });
  }

  /**
   * The one writer of a league's status: a declared move of `LEAGUE_STATUS_MOVES`, only while the
   * league still has a status the move starts from. Null when it did not (another move won, or the
   * league is gone); Postgres re-checks the status after waiting on a writer that held the row.
   */
  private async moveStatus(id: string, move: LeagueStatusMove): Promise<League | null> {
    const [row] = await forgettingReads(ReadMemoKey.league, () =>
      this.prisma.league.updateManyAndReturn({ where: { id, status: { in: [...move.from] } }, data: { status: move.to } }));
    return row ? mapToLeague(row) : null;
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
    status: row.status,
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

/**
 * Writes one league's columns other than its status, which moves only through `moveStatus`
 * (#3024, #3223). Answers the unsent statement, so a caller can put it in an array transaction.
 */
export function updateLeague(db: RepositoryClient | RepositoryTransactionClient, id: string, data: WithoutStatus<Prisma.LeagueUncheckedUpdateManyInput>): Prisma.PrismaPromise<{ id: string }> {
  return db.league.update({ where: { id }, data, select: { id: true } });
}

/** Writes the columns other than the status of the leagues the caller's filter picks; answers the unsent statement. */
export function updateLeaguesWhere(
  db: RepositoryClient | RepositoryTransactionClient,
  where: Prisma.LeagueWhereInput,
  data: WithoutStatus<Prisma.LeagueUncheckedUpdateManyInput>,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.league.updateMany({ where, data });
}
