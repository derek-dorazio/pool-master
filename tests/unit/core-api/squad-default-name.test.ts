import { createUnderDefaultSquadName } from '../../../packages/core-api/src/modules/squads/squad-name';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { takenKeyError } from '../../support/unique-key-taken';

/** A create that answers the name it was given, refusing the `taken` ones as the league's team name key would. */
function createRefusing(taken: readonly string[]) {
  const tried: string[] = [];
  const create = async (name: string): Promise<string> => {
    tried.push(name);
    if (taken.includes(name)) throw await takenKeyError(UniqueKey.SQUAD_NAME);
    return name;
  };
  return { create, tried };
}

describe('createUnderDefaultSquadName', () => {
  it('names a new team after its owner, or "Unknown User" with no name', async () => {
    const { create } = createRefusing([]);
    await expect(createUnderDefaultSquadName({ firstName: 'Derek', lastName: 'Smith' }, create)).resolves.toBe('Derek Smith');
    await expect(createUnderDefaultSquadName({ firstName: '  Derek ', lastName: '' }, create)).resolves.toBe('Derek');
    await expect(createUnderDefaultSquadName({ firstName: '', lastName: '' }, create)).resolves.toBe('Unknown User');
  });

  it('tries the next numbered name each time the league\'s name key refuses one, and stops at the first it takes', async () => {
    const { create, tried } = createRefusing(['Dee Dorazio', 'Dee Dorazio 2']);
    await expect(createUnderDefaultSquadName({ firstName: 'Dee', lastName: 'Dorazio' }, create)).resolves.toBe('Dee Dorazio 3');
    expect(tried).toEqual(['Dee Dorazio', 'Dee Dorazio 2', 'Dee Dorazio 3']);
  });

  it('lets any other failure of the create through untouched, trying no other name', async () => {
    const tried: string[] = [];
    const broken = new Error('connection lost');
    await expect(createUnderDefaultSquadName({ firstName: 'Dee', lastName: 'Dorazio' }, async (name) => {
      tried.push(name);
      throw broken;
    })).rejects.toBe(broken);
    expect(tried).toEqual(['Dee Dorazio']);
  });

  it('after fifty taken names, creates the team under the name plus a random suffix', async () => {
    const taken = ['Dee Dorazio', ...Array.from({ length: 49 }, (_, index) => `Dee Dorazio ${String(index + 2)}`)];
    const { create, tried } = createRefusing(taken);
    await expect(createUnderDefaultSquadName({ firstName: 'Dee', lastName: 'Dorazio' }, create)).resolves.toMatch(/^Dee Dorazio [0-9a-f]{8}$/);
    expect(tried).toHaveLength(51);
  });
});
