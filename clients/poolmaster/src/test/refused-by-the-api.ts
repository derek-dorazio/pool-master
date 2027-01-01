import type { ApiErrorKind } from '@poolmaster/contract';
import { ApiError } from '@/lib/errors';

/**
 * What the client throws when the API refuses: its error envelope, of the kind given. The code is
 * one this build has no words for unless a test names one, so the screen's own sentence shows.
 */
export function refusedByTheApi(kind: ApiErrorKind = 'CONFLICT', code = 'A_CODE_FROM_A_NEWER_API'): ApiError {
  return new ApiError({ error: { code, kind, message: 'For the log.' } });
}
