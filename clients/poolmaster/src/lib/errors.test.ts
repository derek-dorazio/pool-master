import { beforeEach, describe, expect, it, vi } from 'vitest';
import { displayString } from '@poolmaster/contract/display-strings';
import { ApiError, ApiUnexpectedAnswerError, errorCodeMessage, errorIssuePaths, extractErrorMessage, isErrorEnvelope, isConflict, isDeadLink, isNoAccess, isNotThere, isRefusal, notNowCodeOf } from './errors';
import { refusedByTheApi } from '@/test/refused-by-the-api';

const { logged } = vi.hoisted(() => ({ logged: [] as unknown[] }));

vi.mock('@/lib/logger', () => {
  const keep = (payload: unknown) => { logged.push(payload); };
  const logger = { debug: keep, info: keep, warn: keep, error: keep, fatal: keep, child: () => logger };
  return { logger, getLogger: () => logger, getOrCreateClientTraceId: () => 'test-trace-id' };
});

beforeEach(() => { logged.length = 0; });

describe('isErrorEnvelope', () => {
  it('accepts the backend envelope with code, message and optional details', () => {
    expect(isErrorEnvelope({ error: { code: 'NOT_FOUND', kind: 'INVALID_REQUEST', message: 'League not found.' } })).toBe(true);
    expect(isErrorEnvelope({ error: { code: 'X', kind: 'INVALID_REQUEST', message: 'm', details: { field: 'name' } } })).toBe(true);
  });

  it('rejects payloads missing the nested error, its code, or its message', () => {
    expect(isErrorEnvelope(null)).toBe(false);
    expect(isErrorEnvelope('<html>Bad gateway</html>')).toBe(false);
    expect(isErrorEnvelope({ code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'top-level fields are not the envelope' })).toBe(false);
    expect(isErrorEnvelope({ error: { code: 'INTERNAL' } })).toBe(false);
    expect(isErrorEnvelope({ error: { message: 'no code' } })).toBe(false);
  });
});

describe('ApiError', () => {
  it('takes message, code and details from a backend error envelope', () => {
    const err = new ApiError({ error: { code: 'NOT_FOUND', kind: 'INVALID_REQUEST', message: 'League not found.', details: { field: 'name' } } });
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('League not found.');
    expect(err.code).toBe('NOT_FOUND');
    expect(err.details).toEqual({ field: 'name' });
  });

  it('leaves code unset and uses the generic message when the payload is not an envelope', () => {
    const err = new ApiError({ code: 'INTERNAL' });
    expect(err.message).toBe('Something went wrong. Please try again.');
    expect(err.code).toBeUndefined();
  });
});

describe('extractErrorMessage', () => {
  it('shows the code\'s display string, never the backend\'s own message', () => {
    const err = new ApiError({ error: { code: 'CONTEST_FULL', kind: 'CONFLICT', message: 'contest 42 is at capacity (50/50)' } });
    expect(extractErrorMessage(err)).toBe('This contest is full.');
    expect(extractErrorMessage(err)).toBe(displayString('error.CONTEST_FULL'));
  });

  it('shows the screen\'s context wording for a code it words, with the screen\'s words in its placeholders', () => {
    const err = new ApiError({ error: { code: 'PREDICTION_GAME_STARTED', kind: 'CONFLICT', message: 'Match m-1 is not in event e-1.' } });
    expect(extractErrorMessage(err, {
      context: 'gamePicks',
      values: { match: 'game' },
    })).toBe('That game has started, so its pick is locked.');
  });

  it('shows the code\'s own display string when the screen\'s context has no wording for that code', () => {
    const err = new ApiError({ error: { code: 'CONTEST_FULL', kind: 'CONFLICT', message: 'Full.' } });
    expect(extractErrorMessage(err, { context: 'gamePicks' })).toBe('This contest is full.');
  });

  it('tries a screen\'s contexts in order, so the first with wording for the code wins', () => {
    const notPriced = new ApiError({ error: { code: 'CONTEST_EVENT_NOT_PRICED', kind: 'CONFLICT', message: 'x' } });
    const locked = new ApiError({ error: { code: 'CONTEST_ENTRY_LOCKED', kind: 'CONFLICT', message: 'x' } });
    const context = ['bracketEntry', 'contestSetup'] as const;
    expect(extractErrorMessage(notPriced, { context })).toBe('This event’s field has no prices yet, so it cannot hold a budget contest.');
    expect(extractErrorMessage(locked, { context, values: { matches: 'games' } })).toBe('The games have started, so this bracket can no longer change.');
  });

  it('refuses at typecheck a context no screen wording names, such as a misspelled one', () => {
    const err = new ApiError({ error: { code: 'CONTEST_FULL', kind: 'CONFLICT', message: 'Full.' } });
    // @ts-expect-error -- not an error context in the display strings
    expect(extractErrorMessage(err, { context: 'leagueYears' })).toBe('This contest is full.');
  });

  it('shows the caller fallback, not the backend message, for a code this build does not know', () => {
    const err = new ApiError({ error: { code: 'A_CODE_FROM_A_NEWER_API', kind: 'INVALID_REQUEST', message: 'Backend says no.' } });
    expect(extractErrorMessage(err, { fallback: 'We could not save that.' })).toBe('We could not save that.');
    expect(extractErrorMessage(err)).toBe('Something went wrong. Please try again.');
  });

  it('returns the caller fallback for an ApiError built from a non-envelope payload', () => {
    const err = new ApiError({ code: 'INTERNAL' });
    expect(extractErrorMessage(err, { fallback: 'We could not clone this year.' })).toBe('We could not clone this year.');
  });

  it('returns a plain Error\'s message, or the fallback when that message is empty', () => {
    expect(extractErrorMessage(new TypeError('Failed to fetch'))).toBe('Failed to fetch');
    expect(extractErrorMessage(new Error(''), { fallback: 'Try later.' })).toBe('Try later.');
  });

  it('returns the fallback, or the generic default, for null and undefined', () => {
    expect(extractErrorMessage(null, { fallback: 'Try later.' })).toBe('Try later.');
    expect(extractErrorMessage(undefined)).toBe('Something went wrong. Please try again.');
  });
});

describe('words filled from the facts a refusal states', () => {
  const short = (details?: unknown) => new ApiError({ error: { code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', kind: 'CONFLICT', message: 'Refused.', ...(details !== undefined && { details }) } });
  const DETAILS = { field: 'platformTierProfileId', tierNumber: 3, teamCount: 1, minTeamCount: 2 };

  it('says the refusal\'s own numbers with nothing passed by the screen, a zero included', () => {
    expect(extractErrorMessage(short(DETAILS))).toBe('Tier 3 would hold too few teams when the playoff field is full. Teams: 1. A playoff tier holds at least 2.');
    expect(extractErrorMessage(short({ ...DETAILS, teamCount: 0 }))).toBe('Tier 3 would hold too few teams when the playoff field is full. Teams: 0. A playoff tier holds at least 2.');
  });

  it.each([
    [{ names: ['Masters Clutch Card'], more: 0 }, 'Masters Clutch Card'],
    [{ names: ['Masters Clutch Card', 'Open Clutch Card'], more: 0 }, 'Masters Clutch Card and Open Clutch Card'],
    [{ names: ['A', 'B', 'C'], more: 5 }, 'A, B, C, and 5 more'],
  ])('joins the names a refusal states into its sentence, with how many more only where there are more: %j', (strandedClutchCards, list) => {
    const running = new ApiError({ error: { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', kind: 'CONFLICT', message: 'Refused.', details: { strandedClutchCards } } });
    expect(extractErrorMessage(running)).toBe(`Clutch Cards still running in this league: ${list}. The league's scoring, rating and player tier profiles can't change until every one has finished.`);
  });

  it.each([
    ['carries no details', undefined],
    ['carries details that do not parse', { ...DETAILS, teamCount: 'one' }],
  ])('says the caller\'s fallback and logs it, never a sentence with a gap, when the answer %s', (_what, details) => {
    expect(extractErrorMessage(short(details), { fallback: 'We could not save these settings.' })).toBe('We could not save these settings.');
    expect(logged).toEqual([expect.objectContaining({ action: 'error.wordsUnfilled' })]);
  });

  it('refuses at typecheck a screen that passes a value only a refusal states', () => {
    // @ts-expect-error -- a refusal's own fact, never a screen's
    expect(extractErrorMessage(short(DETAILS), { values: { teamCount: 9 } })).toContain('Teams: 1.');
    // @ts-expect-error -- an enum code a refusal states has words of its own; a screen cannot pass it either
    expect(extractErrorMessage(short(DETAILS), { values: { feature: 'x' } })).toContain('Teams: 1.');
  });
});

describe('errorCodeMessage', () => {
  it('reads as the generic sentence with no error in hand, for a code whose words name its refusal\'s numbers', () => {
    expect(errorCodeMessage('PLATFORM_TIER_PROFILE_TIER_TOO_SMALL')).toBe('Something went wrong. Please try again.');
  });

  it('gives a code\'s words with no error in hand, from the screen\'s context first', () => {
    expect(errorCodeMessage('CONTEST_FULL')).toBe('This contest is full.');
    expect(errorCodeMessage('PREDICTION_GAME_STARTED', { context: 'gamePicks', values: { match: 'game' } }))
      .toBe('That game has started, so its pick is locked.');
  });
});

describe('ApiUnexpectedAnswerError', () => {
  it('shows the unexpected-answer display string and keeps the status', () => {
    const err = new ApiUnexpectedAnswerError(200);
    expect(err.status).toBe(200);
    expect(extractErrorMessage(err)).toBe(displayString('page.shared.answerUnexpected'));
  });
});

describe('errorIssuePaths', () => {
  it('reads the path of each validation issue a refusal carries, from an ApiError or a raw envelope', () => {
    const envelope = { error: { code: 'SETTINGS_INVALID', kind: 'VALIDATION', message: 'invalid', details: [{ code: 'custom', path: ['caps', 'ENTRIES_PER_CONTEST', 'PRO'], message: 'falls' }] } };

    expect(errorIssuePaths(new ApiError(envelope))).toEqual([['caps', 'ENTRIES_PER_CONTEST', 'PRO']]);
    expect(errorIssuePaths(envelope)).toEqual([['caps', 'ENTRIES_PER_CONTEST', 'PRO']]);
  });

  it('finds no paths on an error without validation issues, so nothing is placed on a field', () => {
    expect(errorIssuePaths(new ApiError({ error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'conflict' } }))).toEqual([]);
    expect(errorIssuePaths(new Error('network'))).toEqual([]);
  });
});

describe('what an error\'s kind asks of the person', () => {
  it.each([
    'NOT_SIGNED_IN', 'NO_ACCESS', 'NOT_FOUND', 'INVALID_LINK', 'INVALID_REQUEST', 'VALIDATION', 'CONFLICT', 'PLAN_LIMIT',
  ] as const)('takes %s as the API saying no, whatever its code, so no screen offers to try again', (kind) => {
    expect(isRefusal(refusedByTheApi(kind))).toBe(true);
    expect(notNowCodeOf(refusedByTheApi(kind, 'RATE_LIMITED'))).toBeUndefined();
  });

  it.each([
    ['NOT_FOUND', { isNotThere: true }],
    ['NO_ACCESS', { isNoAccess: true }],
    ['INVALID_LINK', { isDeadLink: true }],
    ['CONFLICT', { isConflict: true }],
    ['NOT_SIGNED_IN', {}],
    ['INVALID_REQUEST', {}],
    ['VALIDATION', {}],
    ['PLAN_LIMIT', {}],
    ['RATE_LIMIT', {}],
    ['BUSY', {}],
    ['INTERNAL', {}],
  ] as const)('answers the one question %s is about with yes and every other with no, whatever the code', (kind, yes) => {
    const error = refusedByTheApi(kind);
    expect({ isNotThere: isNotThere(error), isNoAccess: isNoAccess(error), isDeadLink: isDeadLink(error), isConflict: isConflict(error) })
      .toEqual({ isNotThere: false, isNoAccess: false, isDeadLink: false, isConflict: false, ...yes });
  });

  it('answers no to every question where no answer of the API\'s arrived, whatever its status', () => {
    for (const error of [new ApiError('<html>Not found</html>', 404), new TypeError('Failed to fetch'), null]) {
      expect([isNotThere(error), isNoAccess(error), isDeadLink(error), isConflict(error)]).toEqual([false, false, false, false]);
    }
  });

  it.each(['RATE_LIMIT', 'BUSY'] as const)('takes %s as "not now", and gives its code for the words that say what to do', (kind) => {
    expect(isRefusal(refusedByTheApi(kind))).toBe(false);
    expect(notNowCodeOf(refusedByTheApi(kind, 'RATE_LIMITED'))).toBe('RATE_LIMITED');
  });

  it('takes the API\'s own fault, an answer that is not the API\'s, and no answer at all as worth trying again', () => {
    for (const error of [refusedByTheApi('INTERNAL'), new ApiError('<html>Bad gateway</html>', 400), new TypeError('Failed to fetch')]) {
      expect(isRefusal(error)).toBe(false);
      expect(notNowCodeOf(error)).toBeUndefined();
    }
  });
});
