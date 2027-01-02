import { describe, expect, it } from 'vitest';
import { refusedByTheApi } from '@/test/refused-by-the-api';
import { getLeagueLoadErrorCopy } from './league-load-error';

const GENERIC_COPY = {
  title: "We couldn't load this league.",
  body:
    'Use the league selector in the header to switch to one of your active leagues, or return to your welcome page.',
};

describe('getLeagueLoadErrorCopy', () => {
  it('says the viewer has no access when the API refuses them the league, whatever the code', () => {
    expect(getLeagueLoadErrorCopy(refusedByTheApi('NO_ACCESS'))).toEqual({
      title: 'You do not have access to this league.',
      body:
        'Open one of your active leagues from the header selector or return to your welcome page to continue.',
    });
  });

  it('says a league that does not exist is missing, so a mistyped link does not read as broken', () => {
    expect(getLeagueLoadErrorCopy(refusedByTheApi('NOT_FOUND'))).toEqual({
      title: "We can't find this league.",
      body: 'Check the link, or open one of your leagues from the header selector or your welcome page.',
    });
  });

  it('says only that it could not load for any other failure, or none', () => {
    expect(getLeagueLoadErrorCopy(new Error('boom'))).toEqual(GENERIC_COPY);
    expect(getLeagueLoadErrorCopy(refusedByTheApi('INTERNAL'))).toEqual(GENERIC_COPY);
    expect(getLeagueLoadErrorCopy(null)).toEqual(GENERIC_COPY);
  });
});
