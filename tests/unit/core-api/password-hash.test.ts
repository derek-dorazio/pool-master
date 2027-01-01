/** The one home for hashing a password and checking one: every account write and sign-in goes through it. */
import { expect } from '@jest/globals';
import bcrypt from 'bcryptjs';
import { hashPassword, isPasswordOf } from '../../../packages/core-api/src/modules/auth/password-hash';

describe('hashPassword', () => {
  it('makes a hash at the cost it is given that only the same password matches, different each time', async () => {
    const [hash, again] = await Promise.all([hashPassword('Password123!', 12), hashPassword('Password123!', 12)]);

    expect(bcrypt.getRounds(hash)).toBe(12);
    expect(again).not.toBe(hash);
    await expect(isPasswordOf('Password123!', hash)).resolves.toBe(true);
    await expect(isPasswordOf('password123!', hash)).resolves.toBe(false);
  });
});

describe('isPasswordOf', () => {
  it('still matches a password stored under another cost, so changing the cost locks nobody out', async () => {
    const cheaper = await bcrypt.hash('Password123!', 4);

    await expect(isPasswordOf('Password123!', cheaper)).resolves.toBe(true);
  });
});
