/** The CDN invalidator's timings, out of the system config (#4468). */
import type { SystemTuning } from '../core/config';
import type { CdnInvalidatorTuning } from '../core/cdn-invalidator';

/**
 * The settle is not a value of its own: it is when every task has caught up with a save. A task
 * reloads the settings within the fast check and may keep a public read it computed just before
 * that for the live cache's time, so the second send waits both out, and the gather on top.
 */
export function cdnInvalidatorTuning(tuning: SystemTuning): CdnInvalidatorTuning {
  return {
    gatherMs: tuning.cdn.gatherMs,
    maxGatherMs: tuning.cdn.maxGatherMs,
    resendDelaysMs: tuning.rerun.queuedWorkMs,
    settleMs: tuning.cache.liveMs + tuning.checkEvery.fastMs + tuning.cdn.gatherMs,
  };
}
