import { displayString } from '@poolmaster/shared/display-strings';
import { isApiErrorCode, type ApiErrorCode } from '@poolmaster/shared/dto';
import { ApiError } from '@/lib/errors';

const LEAGUE_ACCESS_ERROR_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  'LEAGUE_MEMBERSHIP_REQUIRED',
  'LEAGUE_MEMBERSHIP_INACTIVE',
]);

export function isLeagueAccessError(error: Error | null | undefined) {
  return error instanceof ApiError
    && error.code !== undefined
    && isApiErrorCode(error.code)
    && LEAGUE_ACCESS_ERROR_CODES.has(error.code);
}

export function getLeagueLoadErrorCopy(error: Error | null | undefined) {
  if (isLeagueAccessError(error)) {
    return {
      title: displayString('page.leagues.loadErrorNoAccessTitle'),
      body: displayString('page.leagues.loadErrorNoAccessBody'),
    };
  }

  return {
    title: displayString('page.leagues.loadErrorTitle'),
    body: displayString('page.leagues.loadErrorBody'),
  };
}
