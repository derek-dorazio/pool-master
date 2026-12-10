/**
 * Customers (#1882): the root admin's grids of every league and every user on the platform.
 * Nothing pages or searches them on the server: each grid loads every row and filters on the
 * client (Derek, 2026-11-18). Each read is a fixed number of grouped queries, so it costs the same
 * for ten rows as for ten thousand.
 *
 * Editing goes through the routes that already own each write: a league's plan and its gifted
 * plan's end (`/leagues/:id/plan`, `/leagues/:id/plan-renewal/extend`), a user's name, role and
 * account actions (`/users/:userId/...`).
 */
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { CustomerLeagueCommissioner, CustomerLeagueFacts, CustomerReader } from '@poolmaster/shared/db';
import type { CustomerCommissioner, CustomerLeague, CustomerUser } from '@poolmaster/shared/domain';
import { leagueGiftEndsAt } from '../plans/league-plan-service';

/** Reads the root admin's Customers grids, whole; it writes nothing. */
export class CustomerService {
  constructor(private readonly deps: {
    reader: CustomerReader;
    logger?: FastifyBaseLogger;
    now: Clock;
  }) {}

  /** Every league, by name, each with its commissioners, counts and when its gifted plan ends. */
  async listLeagues(): Promise<CustomerLeague[]> {
    const facts = await this.deps.reader.readLeagueFacts();
    const leagues = customerLeagues(facts, this.deps.now());
    this.deps.logger?.info({ action: 'customers.leagues.success', data: { leagueCount: leagues.length } }, 'Listed every league for Customers');
    return leagues;
  }

  /** Every user, by last then first name, each with the leagues they belong to. */
  async listUsers(): Promise<CustomerUser[]> {
    const users = await this.deps.reader.readUsers();
    this.deps.logger?.info({ action: 'customers.users.success', data: { userCount: users.length } }, 'Listed every user for Customers');
    return users;
  }
}

/** The Leagues grid's rows from what the reader found, in the reader's order. */
export function customerLeagues(facts: CustomerLeagueFacts, now: Date): CustomerLeague[] {
  const commissionersByLeague = commissionersOf(facts.commissioners);
  return facts.leagues.map((league) => ({
    id: league.id,
    leagueCode: league.leagueCode,
    name: league.name,
    isActive: league.isActive,
    plan: league.plan,
    commissioners: commissionersByLeague.get(league.id) ?? [],
    memberCount: facts.memberCounts.get(league.id) ?? 0,
    activeContestCount: facts.activeContestCounts.get(league.id) ?? 0,
    giftEndsAt: leagueGiftEndsAt(league, now),
    createdAt: league.createdAt,
  }));
}

/** Each league's active commissioners, in the reader's order (#2416): all of them, none ranked above another. */
function commissionersOf(commissioners: readonly CustomerLeagueCommissioner[]): Map<string, CustomerCommissioner[]> {
  const byLeague = new Map<string, CustomerCommissioner[]>();
  for (const { leagueId, userId, firstName, lastName } of commissioners) {
    const list = byLeague.get(leagueId) ?? [];
    list.push({ userId, firstName, lastName });
    byLeague.set(leagueId, list);
  }
  return byLeague;
}
