import type { SystemTuning } from '../core/config';
import type { UnitOfWorkLimits } from '../core/unit-of-work';

/** A write route's transaction limits and a job's or sweep's, each reported as slow at the same length. */
export function unitOfWorkLimits({ timeout, database }: SystemTuning): { request: UnitOfWorkLimits; job: UnitOfWorkLimits } {
  const slowMs = database.slowTransactionMs;
  return {
    request: { ...timeout.requestTransaction, slowMs },
    job: { ...timeout.jobTransaction, slowMs },
  };
}
