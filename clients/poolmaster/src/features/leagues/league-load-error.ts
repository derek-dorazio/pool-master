import { displayString } from '@poolmaster/contract/display-strings';
import { isNoAccess, isNotThere } from '@/lib/errors';

export function getLeagueLoadErrorCopy(error: unknown) {
  if (isNotThere(error)) {
    return {
      title: displayString('page.leagues.loadErrorNotFoundTitle'),
      body: displayString('page.leagues.loadErrorNotFoundBody'),
    };
  }

  if (isNoAccess(error)) {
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
