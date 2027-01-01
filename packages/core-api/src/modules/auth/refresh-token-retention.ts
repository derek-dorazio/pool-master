/**
 * Refresh-token retention (#1175): a refresh token is dead once it expires or is revoked, and
 * each refresh revokes one and issues the next, so the table grows by several rows per signed-in
 * member per day. The nightly cleanup deletes the rows expired for longer than the system config's
 * `kept.operatorRowsDays`. Expiry alone covers revoked tokens too: every token expires
 * `session.refreshTokenDays` after it is issued, so a revoked one is deleted at most that much
 * later, without an index on `revoked_at`, which every refresh writes.
 */

import type { RefreshTokenRepository } from '@poolmaster/shared/db';
import { deleteInBatches, type NightlyCleanupStep } from '../../core/nightly-cleanup';
import { DAY_MS } from '@poolmaster/shared/domain';


export class RefreshTokenRetention implements NightlyCleanupStep {
  readonly name = 'refreshTokens';

  constructor(
    private readonly refreshTokens: Pick<RefreshTokenRepository, 'deleteBatchExpiredBefore'>,
    /** How long an expired refresh token is kept, for tracing a session's history. */
    private readonly keptDays: number,
    private readonly batchSize: number,
  ) {}

  /** Deletes the refresh tokens that expired more than `keptDays` before `now`, for the nightly cleanup; answers how many. */
  purge(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.keptDays * DAY_MS);
    return deleteInBatches((limit) => this.refreshTokens.deleteBatchExpiredBefore(cutoff, limit), this.batchSize);
  }
}
