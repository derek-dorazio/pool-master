import { buildDefaultSquadName } from '../../../packages/core-api/src/modules/squads/squad-name';

describe('buildDefaultSquadName', () => {
  it('names a new team after its owner, or "Unknown User" with no name', () => {
    expect(buildDefaultSquadName('Derek', 'Smith')).toBe('Derek Smith');
    expect(buildDefaultSquadName('  Derek ', null)).toBe('Derek');
    expect(buildDefaultSquadName(null, null)).toBe('Unknown User');
  });
});
