import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import { getLeagueLoadErrorCopy, retryCannotHelpLeagueLoad } from './league-load-error';

function apiError(code: string) {
  return new ApiError({ error: { code, kind: 'CONFLICT', message: `${code} from the backend` } });
}

const ACCESS_COPY = {
  title: 'You do not have access to this league.',
  body:
    'Open one of your active leagues from the header selector or return to your welcome page to continue.',
};

const GENERIC_COPY = {
  title: "We couldn't load this league.",
  body:
    'Use the league selector in the header to switch to one of your active leagues, or return to your welcome page.',
};

describe('league load error helpers', () => {
  it('treats ApiErrors coded LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE as league access errors', () => {
    expect(getLeagueLoadErrorCopy(apiError('LEAGUE_MEMBERSHIP_REQUIRED'))).toEqual(ACCESS_COPY);
    expect(getLeagueLoadErrorCopy(apiError('LEAGUE_MEMBERSHIP_INACTIVE'))).toEqual(ACCESS_COPY);
  });

  it('does not treat plain Errors or a missing error as permanent, whatever their message says', () => {
    expect(retryCannotHelpLeagueLoad(new Error('LEAGUE_MEMBERSHIP_REQUIRED'))).toBe(false);
    expect(retryCannotHelpLeagueLoad(null)).toBe(false);
    expect(getLeagueLoadErrorCopy(null)).toEqual(GENERIC_COPY);
  });

  it('returns the no-access copy for a league membership error', () => {
    expect(getLeagueLoadErrorCopy(apiError('LEAGUE_MEMBERSHIP_REQUIRED'))).toEqual(ACCESS_COPY);
  });

  it('returns the generic could-not-load copy for an unexpected load failure', () => {
    expect(getLeagueLoadErrorCopy(new Error('boom'))).toEqual(GENERIC_COPY);
  });

  it('returns the not-found copy for a league that does not exist, so a mistyped link reads as missing rather than broken', () => {
    expect(getLeagueLoadErrorCopy(apiError('LEAGUE_NOT_FOUND'))).toEqual({
      title: "We can't find this league.",
      body: 'Check the link, or open one of your leagues from the header selector or your welcome page.',
    });
  });

  it('says reading again cannot help a league that does not exist or that the viewer may not open, and can help anything else', () => {
    expect(retryCannotHelpLeagueLoad(apiError('LEAGUE_NOT_FOUND'))).toBe(true);
    expect(retryCannotHelpLeagueLoad(apiError('LEAGUE_MEMBERSHIP_REQUIRED'))).toBe(true);
    expect(retryCannotHelpLeagueLoad(new Error('boom'))).toBe(false);
  });
});
