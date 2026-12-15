import { displayString } from '@poolmaster/contract/display-strings';
import { isApiErrorCode, type ApiErrorCode } from '@poolmaster/contract';
import { ApiError, hasErrorCode } from '@/lib/errors';

const LEAGUE_ACCESS_ERROR_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  'LEAGUE_MEMBERSHIP_REQUIRED',
  'LEAGUE_MEMBERSHIP_INACTIVE',
]);

function isLeagueAccessError(error: unknown) {
  return error instanceof ApiError
    && error.code !== undefined
    && isApiErrorCode(error.code)
    && LEAGUE_ACCESS_ERROR_CODES.has(error.code);
}

function isLeagueNotFoundError(error: unknown) {
  return hasErrorCode(error, 'LEAGUE_NOT_FOUND');
}

/** Whether reading the league again cannot help: it does not exist, or the viewer may not open it. */
export function retryCannotHelpLeagueLoad(error: unknown) {
  return isLeagueAccessError(error) || isLeagueNotFoundError(error);
}

export function getLeagueLoadErrorCopy(error: unknown) {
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
