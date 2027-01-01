/**
 * Refresh-token retention (#1175): a refresh token is dead once it expires or is revoked, and
 * each refresh revokes one and issues the next, so the table grows by several rows per signed-in
 * member per day. The nightly cleanup deletes the rows expired for longer than
 * REFRESH_TOKENS_KEPT_DAYS. Expiry alone covers revoked tokens too: every token expires 7 days
 * after it is issued (AuthService's REFRESH_TOKEN_EXPIRY_DAYS), so one revoked a month ago is
 * deleted at most a week later, without an index on `revoked_at`, which every refresh writes.
 */

import type { RefreshTokenRepository } from '@poolmaster/shared/db';
import { deleteInBatches, type NightlyCleanupStep } from '../../core/nightly-cleanup';

/** How long an expired refresh token is kept, for tracing a session's history. */
export const REFRESH_TOKENS_KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

export class RefreshTokenRetention implements NightlyCleanupStep {
  readonly name = 'refreshTokens';

  constructor(
    private readonly refreshTokens: Pick<RefreshTokenRepository, 'deleteBatchExpiredBefore'>,
    private readonly batchSize: number,
  ) {}

  /**
   * Deletes the refresh tokens that expired more than REFRESH_TOKENS_KEPT_DAYS before `now`, for
   * the nightly cleanup; answers how many.
   */
  purge(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - REFRESH_TOKENS_KEPT_DAYS * DAY_MS);
    return deleteInBatches((limit) => this.refreshTokens.deleteBatchExpiredBefore(cutoff, limit), this.batchSize);
  }
}
