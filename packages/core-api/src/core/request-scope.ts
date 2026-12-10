import { outsideQueryUsage } from './request-query-usage';
import { outsideReadMemo } from './request-read-memo';
import { outsideUnitOfWork } from './unit-of-work';

/**
 * Runs `work` outside the request that started it: no read memo, no query count and no unit of
 * work (it opens its own). For work a request starts but does not wait for, such as a background
 * sync or the email sender's drain: it may outlive the request, must read afresh, and its queries
 * and writes are not the request's.
 */
export function outsideRequest<T>(work: () => T): T {
  return outsideUnitOfWork(() => outsideReadMemo(() => outsideQueryUsage(work)));
}
