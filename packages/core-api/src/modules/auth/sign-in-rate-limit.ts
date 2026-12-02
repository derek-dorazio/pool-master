/**
 * Sign-in and sign-up tries per minute (#2404), so a script cannot run a leaked password list
 * against every username.
 *
 * A sign-in counts against the client address and against the username or email it names: the
 * address stops one machine trying many accounts, the identifier stops many machines trying one.
 * Every try counts, right or wrong, so the limit never says whether a password was right. A
 * sign-up counts against the client address alone.
 *
 * The per-identifier limit is the usual trade: anyone who knows a username can hold it at 429 for
 * a minute at a time by sending wrong passwords, locking its owner out of password sign-in for that
 * minute. Password reset is limited separately and stays open, and nothing is locked for longer
 * than the window, which is far cheaper than leaving a password list unlimited against an account.
 *
 * Like every `SlidingWindowRateLimiter` caller this is per core-api task and a deploy empties it,
 * so the real ceiling is the number times the running tasks. That still turns an unlimited
 * stream into a few dozen tries a minute. Override the defaults with `SIGN_IN_PER_ADDRESS_PER_MIN`,
 * `SIGN_IN_PER_IDENTIFIER_PER_MIN` and `SIGN_UP_PER_ADDRESS_PER_MIN`, remembering they are per
 * process.
 */

import type { FastifyBaseLogger } from 'fastify';
import { readPerMinuteLimit, SlidingWindowRateLimiter } from '../../core/sliding-window-rate-limiter';
import { AuthError, normalizeIdentifier } from './auth-service';

/** Room for an office of people signing in behind one address for a draft night. */
const DEFAULT_SIGN_INS_PER_ADDRESS_PER_MINUTE = 30;
/** Far more than a person mistyping a password, far fewer than a password list. */
const DEFAULT_SIGN_INS_PER_IDENTIFIER_PER_MINUTE = 10;
const DEFAULT_SIGN_UPS_PER_ADDRESS_PER_MINUTE = 10;
const MINUTE_MS = 60_000;

/** The one limit a whole core-api process shares, handed to every module with a sign-in or sign-up route. */
export interface SignInRateLimitModuleOptions {
  signInRateLimit: SignInRateLimit;
}

export interface SignInRateLimitDeps {
  logger?: FastifyBaseLogger;
  now?: () => Date;
  signInsPerAddressPerMinute?: number;
  signInsPerIdentifierPerMinute?: number;
  signUpsPerAddressPerMinute?: number;
}

/** Owns the per-minute limits on sign-in and sign-up tries. */
export class SignInRateLimit {
  private readonly signInsByAddress: SlidingWindowRateLimiter;
  private readonly signInsByIdentifier: SlidingWindowRateLimiter;
  private readonly signUpsByAddress: SlidingWindowRateLimiter;

  constructor(private readonly deps: SignInRateLimitDeps = {}) {
    const now = deps.now ?? (() => new Date());
    const nowMs = () => now().getTime();
    this.signInsByAddress = new SlidingWindowRateLimiter(
      deps.signInsPerAddressPerMinute
        ?? readPerMinuteLimit('SIGN_IN_PER_ADDRESS_PER_MIN', DEFAULT_SIGN_INS_PER_ADDRESS_PER_MINUTE),
      MINUTE_MS,
      nowMs,
    );
    this.signInsByIdentifier = new SlidingWindowRateLimiter(
      deps.signInsPerIdentifierPerMinute
        ?? readPerMinuteLimit('SIGN_IN_PER_IDENTIFIER_PER_MIN', DEFAULT_SIGN_INS_PER_IDENTIFIER_PER_MINUTE),
      MINUTE_MS,
      nowMs,
    );
    this.signUpsByAddress = new SlidingWindowRateLimiter(
      deps.signUpsPerAddressPerMinute
        ?? readPerMinuteLimit('SIGN_UP_PER_ADDRESS_PER_MIN', DEFAULT_SIGN_UPS_PER_ADDRESS_PER_MINUTE),
      MINUTE_MS,
      nowMs,
    );
  }

  /**
   * Throws `SIGN_IN_RATE_LIMITED` when this address, or this username or email from any address,
   * has tried too often in the last minute. The identifier is compared without case, as sign-in
   * matches it.
   */
  assertSignInAllowed(clientAddress: string, identifier: string): void {
    const byAddress = this.signInsByAddress.hit(clientAddress).allowed;
    const byIdentifier = byAddress && this.signInsByIdentifier.hit(normalizeIdentifier(identifier)).allowed;
    if (byAddress && byIdentifier) return;
    this.deps.logger?.warn({
      action: 'authService.signIn.rateLimited',
      data: { limitedBy: byAddress ? 'identifier' : 'address' },
    }, 'Rejected sign-in: too many tries');
    throw new AuthError('Too many sign-in tries. Wait a minute and try again.', 'SIGN_IN_RATE_LIMITED', 429);
  }

  /** Throws `SIGN_UP_RATE_LIMITED` when this address has created too many accounts in the last minute. */
  assertSignUpAllowed(clientAddress: string): void {
    if (this.signUpsByAddress.hit(clientAddress).allowed) return;
    this.deps.logger?.warn({
      action: 'authService.signUp.rateLimited',
    }, 'Rejected sign-up: too many from this address');
    throw new AuthError('Too many new accounts from here. Wait a minute and try again.', 'SIGN_UP_RATE_LIMITED', 429);
  }
}
