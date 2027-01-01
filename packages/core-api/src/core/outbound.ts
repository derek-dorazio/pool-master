/**
 * The one way out of the process (#3005): a call to anything that is not our database or our job
 * queue (the sports data provider, the mail provider, Amazon SNS, the CDN) goes through
 * `leavingTheProcess`, inside the adapter, around its one transport call. Inside an open unit of
 * work it throws before the call: a transaction is never held across a network call, and nothing
 * leaves the process for a write that may still roll back. A call made before the unit opens, in an
 * `afterCommit` hook, or between the writes of work that commits each write on its own (the email
 * sender; no job does) is outside
 * any unit and goes ahead. There is no way to allow one inside: such a call is split out of its unit
 * (fetch, then write; or queue it as a job written in the unit) (`architecture-rules.md` §5
 * *What shares a transaction*).
 */

import { inUnitOfWork } from './unit-of-work';

/**
 * A call that leaves the process, made inside an open unit of work: a programming error, so a 500.
 * Its own class, never a `CodedError`: a catch that reads a coded error as a refused rule must not
 * absorb it. `what` names the call (`balldontlie.get`, `ses.send`) and goes to the log.
 */
class OutboundCallInUnitOfWorkError extends Error {
  readonly code = 'OUTBOUND_CALL_IN_UNIT_OF_WORK';

  constructor(readonly what: string) {
    super(`A call that leaves the process ran inside a unit of work (${what}). Call it before the unit opens, after it commits, or queue it as a job: see rules/architecture-rules.md §5.`);
    this.name = 'OutboundCallInUnitOfWorkError';
  }
}

/**
 * Runs `call`, which leaves the process, only when no unit of work is open; throws
 * `OutboundCallInUnitOfWorkError` naming `what` otherwise, before `call` starts.
 */
export function leavingTheProcess<T>(what: string, call: () => T): T {
  if (inUnitOfWork()) throw new OutboundCallInUnitOfWorkError(what);
  return call();
}
