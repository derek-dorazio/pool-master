import { expect } from '@jest/globals';
import { API_ERROR_CODES, ApiErrorKind, type ApiErrorCode } from '@poolmaster/contract';
import { CodedError, PlanFeature } from '@poolmaster/shared/domain';
import { globalErrorHandler, HTTP_STATUS_BY_KIND, sendError, type ErrorLike } from '../../../packages/core-api/src/core/error-handler';
import { PlanFeatureNotIncludedError } from '../../../packages/core-api/src/modules/plans/plan-feature-error';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { apiErrorDefinitions, errorAnsweringServer, messageOf, statusOf } from '../../support/api-error-definitions';
import { asFastifyReply } from '../../support/fastify-doubles';
import { stubRequest } from '../../support/handler-call';

/** What the app's error handler answers `error` with: the status and the envelope it sends. */
function answer(error: ErrorLike): { statusCode: number; envelope: ErrorEnvelope } {
  const sent: { statusCode?: number; envelope?: ErrorEnvelope } = {};
  const reply = asFastifyReply({
    server: errorAnsweringServer,
    status: (statusCode: number) => {
      sent.statusCode = statusCode;
      return reply;
    },
    send: (envelope: ErrorEnvelope) => {
      sent.envelope = envelope;
      return reply;
    },
  });
  globalErrorHandler(error, stubRequest(), reply);
  if (sent.statusCode === undefined || sent.envelope === undefined) throw new Error('The error handler sent no answer.');
  return { statusCode: sent.statusCode, envelope: sent.envelope };
}
const thrown = (message: string, fields: Partial<ErrorLike>): ErrorLike => Object.assign(new Error(message), fields);

describe('the one table from kind to HTTP status (#4434)', () => {
  it('gives every kind of answer one HTTP error status', () => {
    expect(Object.keys(HTTP_STATUS_BY_KIND).sort()).toEqual(Object.values(ApiErrorKind).sort());
    for (const status of Object.values(HTTP_STATUS_BY_KIND)) expect(status).toBeGreaterThanOrEqual(400);
  });

  it.each(Object.values(ApiErrorKind))('answers a code of kind %s with that kind and its status', (kind) => {
    const code = apiErrorDefinitions.allDefinitions().find((definition) => definition.kind === kind)?.code;
    if (code === undefined) throw new Error(`No error code has the kind ${kind}`);

    const { statusCode, envelope } = answer(thrown('what happened, for the log', { code }));

    expect(statusCode).toBe(HTTP_STATUS_BY_KIND[kind]);
    expect(envelope.error).toMatchObject({ code, kind });
  });

  it.each<[ApiErrorCode, number, number]>([
    ['CONTEST_NOT_FOUND', 400, 404],
    ['CONTEST_ENTRY_LOCKED', 400, 409],
    ['SPORT_LEAGUE_NOT_FOUND', 400, 404],
    ['LEAGUE_PERMISSION_DENIED', 500, 403],
    ['BUSY_TRY_AGAIN', 200, 503],
  ])('answers %s with its kind\'s status whatever status the thrown error carries (%i becomes %i)', (code, carried, answered) => {
    expect(answer(thrown('refused', { code, statusCode: carried })).statusCode).toBe(answered);
  });

  it('answers a thrown error that carries a code and no status at all with the code\'s kind\'s status', () => {
    expect(answer(thrown('refused', { code: 'CUP_CROWNED' })).statusCode).toBe(409);
  });
});

describe('the error definitions', () => {
  it('describe every code in fixed words that name no request value, ending in a full stop', () => {
    for (const { code, description } of apiErrorDefinitions.allDefinitions()) {
      expect(`${code}: ${description}`).toMatch(/^[A-Z0-9_]+: [A-Z].*\.$/);
      expect(`${code}: ${description}`).not.toMatch(/\$\{|\b[0-9a-f]{8}-[0-9a-f]{4}-/);
    }
  });

  it('answer every listed code, in the list\'s own order', () => {
    expect(apiErrorDefinitions.allDefinitions().map((definition) => definition.code)).toEqual([...API_ERROR_CODES]);
  });

  it('say a busy write, a rate limit and an unexpected fault can be tried again unchanged, and a refusal cannot', () => {
    const retryable = (code: ApiErrorCode) => apiErrorDefinitions.definitionOf(code).retryable;

    expect(['BUSY_TRY_AGAIN', 'RATE_LIMITED', 'SIGN_IN_RATE_LIMITED', 'INTERNAL_ERROR'].map((code) => retryable(code as ApiErrorCode))).toEqual([true, true, true, true]);
    expect(['CONTEST_NOT_FOUND', 'CONTEST_ENTRY_LOCKED', 'WRITE_OUTSIDE_UNIT_OF_WORK', 'PROVIDER_NOT_RUNNING', 'PROVIDER_LEAGUE_REFUSED'].map((code) => retryable(code as ApiErrorCode))).toEqual([false, false, false, false, false]);
  });
});

describe('global error handler envelopes', () => {
  it('sends a listed code\'s fixed description as the message, and keeps the thrown message, with its ids, out of the answer', () => {
    const { envelope } = answer(new CodedError('CONTEST_NOT_FOUND', 'Contest 7f3c was not found for user 99'));

    expect(envelope).toEqual({ error: { code: 'CONTEST_NOT_FOUND', kind: ApiErrorKind.NOT_FOUND, message: messageOf('CONTEST_NOT_FOUND') } });
    expect(envelope.error.message).not.toContain('7f3c');
  });

  it('an error with no code or status reaches the client as a 500 INTERNAL_ERROR with its fixed message, whatever its class name', () => {
    const renamed = Object.assign(new Error('boom'), { name: 'LeagueNotFoundError' });

    expect(answer(renamed)).toEqual({
      statusCode: 500,
      envelope: { error: { code: 'INTERNAL_ERROR', kind: ApiErrorKind.INTERNAL, message: messageOf('INTERNAL_ERROR') } },
    });
  });

  it.each([
    ['a Prisma message naming a table', thrown('Unique constraint failed on the fields: (`email`) in table `users`', { code: 'P2002' })],
    ['a connection error naming a host', thrown('connect ECONNREFUSED db.internal:5432', { code: 'ECONNREFUSED' })],
    ['a Fastify error on a 5xx', thrown('Reply was already sent', { code: 'FST_ERR_REP_ALREADY_SENT', statusCode: 500 })],
    ['a 5xx thrown with a listed code and its own message', thrown('The results feed is not configured', { code: 'INTERNAL_ERROR', statusCode: 500 })],
  ])('%s never reaches the client: a fault answers 500 INTERNAL_ERROR with the fixed message', (_label, error) => {
    expect(answer(error)).toMatchObject({ statusCode: 500, envelope: { error: { code: 'INTERNAL_ERROR', message: messageOf('INTERNAL_ERROR') } } });
  });

  it('answers a 4xx with an unlisted code as a 400 BAD_REQUEST of kind INVALID_REQUEST, never with the unlisted code or its message', () => {
    expect(answer(thrown('nope', { code: 'SOMETHING_UNLISTED', statusCode: 409 }))).toEqual({
      statusCode: 400,
      envelope: { error: { code: 'BAD_REQUEST', kind: ApiErrorKind.INVALID_REQUEST, message: messageOf('BAD_REQUEST') } },
    });
  });

  it('keeps a Fastify FST_ERR_ code as it is, listed or not, and answers it as a request that does not fit', () => {
    const mediaType = thrown('Unsupported Media Type', { code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', statusCode: 415 });

    expect(answer(mediaType)).toMatchObject({ statusCode: 400, envelope: { error: { code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', kind: ApiErrorKind.INVALID_REQUEST } } });
  });

  it.each<[number, ApiErrorKind, number]>([
    [401, ApiErrorKind.NOT_SIGNED_IN, 401],
    [403, ApiErrorKind.NO_ACCESS, 403],
    [404, ApiErrorKind.NOT_FOUND, 404],
    [429, ApiErrorKind.RATE_LIMIT, 429],
    [413, ApiErrorKind.INVALID_REQUEST, 400],
  ])('names the kind of a framework error born with status %i and no code of ours as %s, and answers that kind\'s status %i', (carried, kind, answered) => {
    expect(answer(thrown('from Fastify or a plugin', { code: 'FST_SOMETHING', statusCode: carried }))).toMatchObject({ statusCode: answered, envelope: { error: { kind } } });
  });
});

describe('typed error details (#3557)', () => {
  const stranded = { strandedClutchCards: [{ contestId: '00000000-0000-4000-8000-0000000000c1', name: 'Masters Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a1', sportLeagueName: 'PGA Tour' }], strandedClutchCardTotal: 1 };

  it('sends the details of a code that carries them, as its refusal was made with them', () => {
    const error = new CodedError('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', 'PGA Tour would no longer offer the Clutch Card.', stranded);

    expect(answer(error).envelope).toEqual({ error: { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', kind: ApiErrorKind.CONFLICT, message: messageOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING'), details: stranded } });
  });

  it('sends a plan refusal thrown past its route with the feature it lacks, as a plan limit', () => {
    expect(answer(new PlanFeatureNotIncludedError(PlanFeature.RECORD_BOOK)).envelope.error).toEqual({
      code: 'PLAN_FEATURE_NOT_INCLUDED', kind: ApiErrorKind.PLAN_LIMIT, message: messageOf('PLAN_FEATURE_NOT_INCLUDED'), details: { feature: PlanFeature.RECORD_BOOK },
    });
  });

  it('sends a refusal\'s typed details for a code that carries them, and a refused schema\'s validation issues', () => {
    const validation = [{ instancePath: '/name', message: 'must be string' }];
    const invalid = thrown('body/name must be string', { code: 'FST_ERR_VALIDATION', statusCode: 400, validation });

    expect(answer(new CodedError('LEAGUE_CODE_RESERVED', 'Reserved', { field: 'leagueCode' })).envelope.error).toMatchObject({ code: 'LEAGUE_CODE_RESERVED', details: { field: 'leagueCode' } });
    expect(answer(invalid)).toMatchObject({ statusCode: 400, envelope: { error: { code: 'FST_ERR_VALIDATION', kind: ApiErrorKind.INVALID_REQUEST, details: validation } } });
  });

  it('sends no details for a code that carries none, nor for a fault, whatever the error holds', () => {
    const plain = thrown('Sport league not found.', { code: 'SPORT_LEAGUE_NOT_FOUND', details: { secret: 'internal' } });
    const fault = thrown('boom', { details: stranded, validation: [{ instancePath: '/name' }] });

    expect(answer(plain).envelope.error).not.toHaveProperty('details');
    expect(answer(fault).envelope.error).not.toHaveProperty('details');
  });

  it('refuses to compile a listed code made without its details, or any other code made with details', () => {
    // @ts-expect-error SPORT_LEAGUE_CLUTCH_CARD_RUNNING is made with the Clutch Cards it strands.
    const missing = new CodedError('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', 'refused');
    // @ts-expect-error SPORT_LEAGUE_NOT_FOUND carries no details.
    const extra = new CodedError('SPORT_LEAGUE_NOT_FOUND', 'missing', stranded);
    // @ts-expect-error PROVIDER_SWITCH_NOT_READY's details are its state, blockers and Clutch Cards, not these alone.
    const wrong = new CodedError('PROVIDER_SWITCH_NOT_READY', 'not ready', stranded);

    expect([missing.details, extra.details, wrong.details]).toEqual([undefined, stranded, stranded]);
  });
});

describe('a refusal a hook or handler sends (#4526)', () => {
  it('answers the code with its kind\'s status, its definition\'s message and the details given', () => {
    const send = jest.fn();
    const status = jest.fn().mockReturnValue({ send });

    sendError(asFastifyReply({ server: errorAnsweringServer, status }), 'LEAGUE_FEATURE_SWITCHED_OFF', { feature: PlanFeature.CUP_STANDINGS });

    expect(status).toHaveBeenCalledWith(statusOf('LEAGUE_FEATURE_SWITCHED_OFF'));
    expect(send).toHaveBeenCalledWith({
      error: expect.objectContaining({ code: 'LEAGUE_FEATURE_SWITCHED_OFF', message: messageOf('LEAGUE_FEATURE_SWITCHED_OFF'), details: { feature: PlanFeature.CUP_STANDINGS } }),
    });
  });
});
