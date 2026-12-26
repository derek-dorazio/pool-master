import { activeLeagueMembers } from '../../../packages/core-api/src/modules/notifications/league-members';
import { buildUser } from '../../factories';

// Who an email to the whole league goes to (#1255): each of its active members whose own account is active.

describe('activeLeagueMembers', () => {
  it('lists the league\'s active members in the order read, leaving out one whose account is closed', async () => {
    const [boss, member, closed] = [buildUser(), buildUser(), buildUser({ status: 'INACTIVE' })];
    const findActiveByLeague = jest.fn(async () => [boss, closed, member]);

    const members = await activeLeagueMembers({ findActiveByLeague }, 'league-1');

    expect(members.map(({ id }) => id)).toEqual([boss.id, member.id]);
    expect(findActiveByLeague).toHaveBeenCalledWith('league-1');
  });
});
