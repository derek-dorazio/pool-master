/**
 * What kind of failure a job's error is (#1861), for Activity's Error column. An error that knows
 * its own kind says so with `jobErrorType` (a provider client's request error, a contract
 * mismatch); otherwise its cause chain is read, a timed-out request or a schema failure is
 * recognised by name, and anything else is OTHER.
 */

import { JobErrorType } from '@poolmaster/shared/domain';

/** An error that knows which kind of job failure it is. */
export interface ClassifiedJobError {
  readonly jobErrorType: JobErrorType;
}

/** The names an aborted or timed-out fetch raises. */
const TIMEOUT_ERROR_NAMES = new Set(['AbortError', 'TimeoutError']);

/** An error, then what caused it, then what caused that; each once, so a cycle of causes ends. */
function causeChainOf(error: unknown): Set<Error> {
  const chain = new Set<Error>();
  let current = error;
  while (current instanceof Error && !chain.has(current)) {
    chain.add(current);
    current = current.cause;
  }
  return chain;
}

/** The kind of an HTTP status a provider answered with. */
export function jobErrorTypeOfStatus(status: number): JobErrorType {
  return status === 429 ? JobErrorType.RATE_LIMITED : JobErrorType.PROVIDER_ERROR;
}

/** The Activity error kind of a failed job's error; the one classifier of job errors. */
export function jobErrorTypeOf(error: unknown): JobErrorType {
  for (const current of causeChainOf(error)) {
    if (isClassified(current)) return current.jobErrorType;
    if (TIMEOUT_ERROR_NAMES.has(current.name)) return JobErrorType.TIMEOUT;
    if (current.name === 'ZodError') return JobErrorType.BAD_DATA;
  }
  return JobErrorType.OTHER;
}

function isClassified(error: Error): error is Error & ClassifiedJobError {
  const kind = (error as Partial<ClassifiedJobError>).jobErrorType;
  return typeof kind === 'string' && kind in JobErrorType;
}

/**
 * An error that says its job should simply run again later (league model slice 1c), such as a
 * provider rate limiting the call: the job is queued again for `deferUntil`, and the try does not
 * count toward its attempts.
 */
export interface DeferredJobError {
  readonly deferUntil: Date;
}

/** When the error, or an error in its cause chain, asks for its job to run again; null if none does. */
export function jobDeferredUntilOf(error: unknown): Date | null {
  for (const current of causeChainOf(error)) {
    const deferUntil = (current as Partial<DeferredJobError>).deferUntil;
    if (deferUntil instanceof Date) return deferUntil;
  }
  return null;
}
