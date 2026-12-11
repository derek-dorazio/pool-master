import { expect } from '@jest/globals';
import { AuthError } from '../../../packages/core-api/src/modules/auth/auth-service';
import { SignInRateLimit } from '../../../packages/core-api/src/modules/auth/sign-in-rate-limit';

function limitAt(start: Date) {
  let now = start;
  const limit = new SignInRateLimit({ now: () => now, signInsPerAddressPerMinute: 4, signInsPerIdentifierPerMinute: 2, signUpsPerAddressPerMinute: 1 });
  return { limit, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

function refusalOf(attempt: () => void): { code: string; statusCode: number } | null {
  try {
    attempt();
    return null;
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    return { code: error.code, statusCode: error.statusCode };
  }
}

describe('the sign-in and sign-up limits', () => {
  it('refuses the sign-in after the limit on one username with 429 SIGN_IN_RATE_LIMITED, whatever its case, and lets it in again once the window passes', () => {
    const { limit, advance } = limitAt(new Date('2026-12-02T12:00:00Z'));
    limit.assertSignInAllowed('198.51.100.1', 'Riley');
    limit.assertSignInAllowed('198.51.100.2', 'riley ');

    expect(refusalOf(() => limit.assertSignInAllowed('198.51.100.3', 'RILEY'))).toEqual({ code: 'SIGN_IN_RATE_LIMITED', statusCode: 429 });
    advance(60_001);
    expect(refusalOf(() => limit.assertSignInAllowed('198.51.100.3', 'riley'))).toBeNull();
  });

  it('does not count one username\'s tries against another', () => {
    const { limit } = limitAt(new Date('2026-12-02T12:00:00Z'));
    limit.assertSignInAllowed('198.51.100.1', 'riley');
    limit.assertSignInAllowed('198.51.100.1', 'riley');

    expect(refusalOf(() => limit.assertSignInAllowed('198.51.100.1', 'sam'))).toBeNull();
  });

  it('refuses the sign-in after the limit from one address whatever username it names, and does not count the refused try against that username', () => {
    const { limit } = limitAt(new Date('2026-12-02T12:00:00Z'));
    for (const name of ['a', 'b', 'c', 'd']) limit.assertSignInAllowed('203.0.113.50', name);

    expect(refusalOf(() => limit.assertSignInAllowed('203.0.113.50', 'riley'))).toEqual({ code: 'SIGN_IN_RATE_LIMITED', statusCode: 429 });
    expect(refusalOf(() => limit.assertSignInAllowed('203.0.113.51', 'riley'))).toBeNull();
    expect(refusalOf(() => limit.assertSignInAllowed('203.0.113.51', 'riley'))).toBeNull();
  });

  it('refuses the sign-up after the limit from one address with 429 SIGN_UP_RATE_LIMITED, lets another address sign up, and lets it in again once the window passes', () => {
    const { limit, advance } = limitAt(new Date('2026-12-02T12:00:00Z'));
    limit.assertSignUpAllowed('192.0.2.10');

    expect(refusalOf(() => limit.assertSignUpAllowed('192.0.2.10'))).toEqual({ code: 'SIGN_UP_RATE_LIMITED', statusCode: 429 });
    expect(refusalOf(() => limit.assertSignUpAllowed('192.0.2.11'))).toBeNull();
    advance(60_001);
    expect(refusalOf(() => limit.assertSignUpAllowed('192.0.2.10'))).toBeNull();
  });

  it('reads its limits from the environment when none is given, and refuses a limit that is not a whole number of at least 1', () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { SIGN_IN_PER_ADDRESS_PER_MIN: '1', SIGN_IN_PER_IDENTIFIER_PER_MIN: '5', SIGN_UP_PER_ADDRESS_PER_MIN: '5' });
      const limit = new SignInRateLimit({ now: () => new Date() });
      limit.assertSignInAllowed('198.51.100.1', 'riley');
      expect(refusalOf(() => limit.assertSignInAllowed('198.51.100.1', 'sam'))).toEqual({ code: 'SIGN_IN_RATE_LIMITED', statusCode: 429 });

      process.env['SIGN_UP_PER_ADDRESS_PER_MIN'] = 'none';
      expect(() => new SignInRateLimit({ now: () => new Date() })).toThrow('SIGN_UP_PER_ADDRESS_PER_MIN must be a whole number of at least 1');
    } finally {
      process.env = saved;
    }
  });
});
