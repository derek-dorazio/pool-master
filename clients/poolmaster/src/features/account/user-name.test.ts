import { describe, expect, it } from 'vitest';
import { formatUserInitials } from './user-name';

describe('formatUserInitials', () => {
  it('takes the first letter of the first and last name, in capitals', () => {
    expect(formatUserInitials(' derek ', 'dorazio')).toBe('DD');
  });

  it('gives one letter when only one name is present', () => {
    expect(formatUserInitials('Derek', null)).toBe('D');
    expect(formatUserInitials('  ', 'Dorazio')).toBe('D');
  });

  it('gives null when the user has no name at all, so the button shows a person icon', () => {
    expect(formatUserInitials(undefined, undefined)).toBeNull();
    expect(formatUserInitials(' ', '')).toBeNull();
  });
});
