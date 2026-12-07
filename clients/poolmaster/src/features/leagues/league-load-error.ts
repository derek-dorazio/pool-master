import { displayString } from '@poolmaster/shared/display-strings';
import { isApiErrorCode, type ApiErrorCode } from '@poolmaster/shared/dto';
import { ApiError } from '@/lib/errors';

const LEAGUE_ACCESS_ERROR_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  'LEAGUE_MEMBERSHIP_REQUIRED',
  'LEAGUE_MEMBERSHIP_INACTIVE',
]);

function isLeagueAccessError(error: Error | null | undefined) {
  return error instanceof ApiError
    && error.code !== undefined
    && isApiErrorCode(error.code)
    && LEAGUE_ACCESS_ERROR_CODES.has(error.code);
}

function isLeagueNotFoundError(error: Error | null | undefined) {
  return error instanceof ApiError && error.code === 'LEAGUE_NOT_FOUND';
}

/** Whether reading the league again cannot help: it does not exist, or the viewer may not open it. */
export function retryCannotHelpLeagueLoad(error: Error | null | undefined) {
  return isLeagueAccessError(error) || isLeagueNotFoundError(error);
}

export function getLeagueLoadErrorCopy(error: Error | null | undefined) {
  if (isLeagueNotFoundError(error)) {
    return {
      title: displayString('page.leagues.loadErrorNotFoundTitle'),
      body: displayString('page.leagues.loadErrorNotFoundBody'),
    };
  }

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
