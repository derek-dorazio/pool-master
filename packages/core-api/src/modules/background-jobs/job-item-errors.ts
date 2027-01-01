/**
 * A failed item of a job, from the error it failed of (#4476): classified and worded as a job's own
 * failure is, so an item's error kind on Activity means what a job's does.
 */

import type { BackgroundJobItemError } from '@poolmaster/shared/domain';
import { errorMessageWithCause } from '../../core/error-message';
import { jobErrorTypeOf } from './job-error-type';

/** The item error of `item`, which failed of `error`. The codec cuts the text when it is kept. */
export function itemErrorOf(item: Pick<BackgroundJobItemError, 'name' | 'subjectId'>, error: unknown): BackgroundJobItemError {
  return { ...item, errorType: jobErrorTypeOf(error), error: errorMessageWithCause(error) };
}
