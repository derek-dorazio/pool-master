/**
 * Customers (#1882): the root admin's grids of every league and every user on the platform.
 * Nothing pages or searches them on the server: each grid loads every row and filters on the
 * client (Derek, 2026-11-18). Each read is one question to each owner of the facts it shows (#3997),
 * however many rows there are, joined here by id.
 *
 * Editing goes through the routes that already own each write: a league's plan and its gifted
 * plan's end (`/leagues/:id/plan`, `/leagues/:id/plan-renewal/extend`), a user's name, role and
 * account actions (`/users/:userId/...`).
 */
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, LeagueMembershipRepository, LeagueRepository, LeagueUser, UserRepository } from '@poolmaster/shared/db';
import type { CustomerCommissioner, CustomerLeague, CustomerUser, CustomerUserLeague, League, User } from '@poolmaster/shared/domain';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';

export interface CustomerServiceDeps {
  leagues: Pick<LeagueRepository, 'findAllForCustomers'>;
  memberships: Pick<LeagueMembershipRepository, 'findCommissionersOfLeagues' | 'countActiveByLeagues' | 'findLeaguesOfActiveMembers'>;
  contests: Pick<ContestRepository, 'countActiveByLeagues'>;
  users: Pick<UserRepository, 'findAllForCustomers' | 'findByIds'>;
  planEntitlements: Pick<PlanEntitlementsService, 'giftEndsAt'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What the Leagues grid's rows are computed from. */
export interface CustomerLeagueFacts {
  /** By name. */
  leagues: readonly League[];
  /** Every league's active commissioners, by last then first name and then user id. */
  commissioners: readonly LeagueUser[];
  /** The commissioners' accounts. */
  users: readonly Pick<User, 'id' | 'firstName' | 'lastName'>[];
  /** Active members per league id; a league with none is absent. */
  memberCounts: ReadonlyMap<string, number>;
  /** Open and live contests per league id; a league with none is absent. */
  activeContestCounts: ReadonlyMap<string, number>;
  /** When each league's gifted plan ends while it runs, else null. */
  giftEndsAt: ReadonlyMap<string, Date | null>;
}

/** Reads the root admin's Customers grids, whole; it writes nothing. */
export class CustomerService {
  constructor(private readonly deps: CustomerServiceDeps) {}

  /** Every league, by name, each with its commissioners, counts and when its gifted plan ends. */
  async listLeagues(): Promise<CustomerLeague[]> {
    const leagues = await this.deps.leagues.findAllForCustomers();
    const leagueIds = leagues.map((league) => league.id);
    const [commissioners, memberCounts, activeContestCounts] = await Promise.all([
      this.deps.memberships.findCommissionersOfLeagues(leagueIds),
      this.deps.memberships.countActiveByLeagues(leagueIds),
      this.deps.contests.countActiveByLeagues(leagueIds),
    ]);
    const users = await this.deps.users.findByIds([...new Set(commissioners.map((commissioner) => commissioner.userId))]);
    const now = this.deps.now();
    const giftEndsAt = new Map(leagues.map((league) => [league.id, this.deps.planEntitlements.giftEndsAt(league, now)]));
    const rows = customerLeagues({ leagues, commissioners, users, memberCounts, activeContestCounts, giftEndsAt });
    this.deps.logger?.info({ action: 'customers.leagues.success', data: { leagueCount: rows.length } }, 'Listed every league for Customers');
    return rows;
  }

  /** Every user, by last then first name, each with the leagues they belong to. */
  async listUsers(): Promise<CustomerUser[]> {
    const accounts = await this.deps.users.findAllForCustomers();
    const leaguesByUser = new Map<string, CustomerUserLeague[]>();
    for (const { userId, league } of await this.deps.memberships.findLeaguesOfActiveMembers(accounts.map((account) => account.id))) {
      leaguesByUser.set(userId, [...(leaguesByUser.get(userId) ?? []), league]);
    }
    const users = accounts.map((account) => ({ ...account, leagues: leaguesByUser.get(account.id) ?? [] }));
    this.deps.logger?.info({ action: 'customers.users.success', data: { userCount: users.length } }, 'Listed every user for Customers');
    return users;
  }
}

/** The Leagues grid's rows, in the leagues' order. */
export function customerLeagues(facts: CustomerLeagueFacts): CustomerLeague[] {
  const commissionersByLeague = commissionersOf(facts);
  return facts.leagues.map((league) => ({
    id: league.id,
    leagueCode: league.leagueCode,
    name: league.name,
    status: league.status,
    plan: league.plan,
    commissioners: commissionersByLeague.get(league.id) ?? [],
    memberCount: facts.memberCounts.get(league.id) ?? 0,
    activeContestCount: facts.activeContestCounts.get(league.id) ?? 0,
    giftEndsAt: facts.giftEndsAt.get(league.id) ?? null,
    createdAt: league.createdAt,
  }));
}

/** Each league's active commissioners, in name order (#2416): all of them, none ranked above another. */
function commissionersOf({ commissioners, users }: Pick<CustomerLeagueFacts, 'commissioners' | 'users'>): Map<string, CustomerCommissioner[]> {
  const usersById = new Map(users.map((user) => [user.id, user]));
  const byLeague = new Map<string, CustomerCommissioner[]>();
  for (const { leagueId, userId } of commissioners) {
    const user = usersById.get(userId);
    // An account deleted between the two reads is no longer a commissioner.
    if (user === undefined) continue;
    byLeague.set(leagueId, [...(byLeague.get(leagueId) ?? []), { userId, firstName: user.firstName, lastName: user.lastName }]);
  }
  return byLeague;
}
