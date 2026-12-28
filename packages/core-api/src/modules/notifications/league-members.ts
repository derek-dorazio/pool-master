import type { UserRepository } from '@poolmaster/shared/db';
import { isActiveAccount, type User } from '@poolmaster/shared/domain';

/**
 * The people an email to the whole league goes to: its active members whose accounts are active,
 * each once, by name, commissioners included.
 * Don't use for: an email only some of them get. Use `UserRepository.findActiveCommissioners`,
 * or `findActiveCommissionersAnd` or `findActiveMembersAmong` with the people's ids.
 */
export async function activeLeagueMembers(users: Pick<UserRepository, 'findActiveByLeague'>, leagueId: string): Promise<User[]> {
  return (await users.findActiveByLeague(leagueId)).filter(isActiveAccount);
}
