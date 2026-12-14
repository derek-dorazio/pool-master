import { describe, expect, it } from 'vitest';
import { participantEditLabel } from './event-participant-form';

describe('a field participant\'s Edit button', () => {
  it('names what its form changes: tier and price before release, seed and rank where no feed sets them, or both', () => {
    expect(participantEditLabel({ tierAndPrice: true, orderValues: false })).toBe('Change tier and price');
    expect(participantEditLabel({ tierAndPrice: false, orderValues: true })).toBe('Correct seed and rank');
    expect(participantEditLabel({ tierAndPrice: true, orderValues: true })).toBe('Change tier and price, correct seed and rank');
  });
});
