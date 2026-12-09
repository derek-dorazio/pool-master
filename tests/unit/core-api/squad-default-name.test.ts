import { resolveAvailableDefaultSquadName } from '../../../packages/core-api/src/modules/squads/squad-name';
import { fakeSquadRepo } from '../../support/repo-fakes';

/** A league with no team names taken yet. */
const NO_TEAMS = fakeSquadRepo({ findByLeagueAndName: async () => null });

describe('resolveAvailableDefaultSquadName', () => {
  it('names a new team after its owner, or "Unknown User" with no name', async () => {
    await expect(resolveAvailableDefaultSquadName(NO_TEAMS, 'league-1', 'Derek', 'Smith')).resolves.toBe('Derek Smith');
    await expect(resolveAvailableDefaultSquadName(NO_TEAMS, 'league-1', '  Derek ', null)).resolves.toBe('Derek');
    await expect(resolveAvailableDefaultSquadName(NO_TEAMS, 'league-1', null, null)).resolves.toBe('Unknown User');
  });
});
