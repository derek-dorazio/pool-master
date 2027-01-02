import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { profileErrors, profileIdentityOf } from './profile-identity';

const next = () => 'next map';
const words = profileErrors(next);
const schema = z.object({ code: z.string().regex(/^[A-Z]+$/), description: z.string().min(1), name: z.string().min(1), tiers: z.array(z.number().int()) });

function messageFor(value: unknown): string | undefined {
  return schema.safeParse(value, { error: words }).error?.issues.at(0)?.message;
}

const valid = { code: 'SIX', description: 'Six tiers', name: 'Six', tiers: [1] };

describe('a profile form', () => {
  it('sends its code, name and description trimmed, and the rest as typed', () => {
    expect(profileIdentityOf({ code: ' SIX ', name: ' Six ', description: ' Six tiers ', tierCount: 6 })).toEqual({ code: 'SIX', name: 'Six', description: 'Six tiers', tierCount: 6 });
  });

  it('words a code that is not capitals in its own words', () => {
    expect(messageFor({ ...valid, code: 'six' })).toBe('Use capital letters, digits and underscores, starting with a letter.');
  });

  it('words an empty description in its own words', () => {
    expect(messageFor({ ...valid, description: '' })).toBe('Say what the profile is for.');
  });

  it('leaves an identity field issue it has no words for to the next map', () => {
    expect(messageFor({ ...valid, name: '' })).toBe('next map');
  });

  it('leaves an issue under a list position, or at the top, to the next map', () => {
    expect(messageFor({ ...valid, tiers: [1.5] })).toBe('next map');
    expect(messageFor('not a profile')).toBe('next map');
  });
});
