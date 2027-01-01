import { describe, expect, it } from 'vitest';
import { participantEditLabel } from './event-participant-form';

describe('a field participant\'s Edit button', () => {
  it('names what its form changes: the tier before release, seed and rank where no feed sets them, or both', () => {
    expect(participantEditLabel({ tier: true, orderValues: false })).toBe('Change tier');
    expect(participantEditLabel({ tier: false, orderValues: true })).toBe('Correct seed and rank');
    expect(participantEditLabel({ tier: true, orderValues: true })).toBe('Change tier, correct seed and rank');
  });
});
