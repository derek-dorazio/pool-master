import { expect } from '@jest/globals';
import { createErrorEnvelopeFromError } from '../../../packages/core-api/src/core/error-handler';
import { ContestEntryNotFoundError, ContestNotFoundError } from '../../../packages/core-api/src/modules/contests/service';
import { InvitationNotFoundError } from '../../../packages/core-api/src/modules/leagues/invitation-service';
import { LeagueCodeReservedError, LeagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';
import { ParticipantNotFoundError } from '../../../packages/core-api/src/modules/participants/service';
import { SquadNotFoundError } from '../../../packages/core-api/src/modules/squads/errors';
import { SportCatalogError } from '../../../packages/core-api/src/modules/sport-catalog/errors';
import { PlanFeatureNotIncludedError } from '../../../packages/core-api/src/modules/plans/plan-feature-error';
import { PlanFeature, RefusalOffer } from '@poolmaster/shared/domain';
import { refusal } from '../../support/refusal';

describe('global error handler envelopes', () => {
  it.each<[Error & { statusCode: number }, string]>([
    [new ContestNotFoundError('c-1'), 'CONTEST_NOT_FOUND'],
    [new ContestEntryNotFoundError('c-1', 's-1'), 'CONTEST_ENTRY_NOT_FOUND'],
    [new LeagueNotFoundError('l-1'), 'LEAGUE_NOT_FOUND'],
    [new ParticipantNotFoundError('p-1'), 'PARTICIPANT_NOT_FOUND'],
    [new InvitationNotFoundError('code-1'), 'LEAGUE_INVITATION_NOT_FOUND'],
    [refusal('LEAGUE_MEMBER_NOT_FOUND', 404), 'LEAGUE_MEMBER_NOT_FOUND'],
    [new SquadNotFoundError('Squad not found'), 'SQUAD_NOT_FOUND'],
  ])('a thrown %p reaches the client as a 404 envelope with code %s', (error, code) => {
    expect(error.statusCode).toBe(404);
    expect(createErrorEnvelopeFromError(error)).toEqual({
      error: { code, message: error.message },
    });
  });

  it('an error with no code or status reaches the client as INTERNAL_ERROR with the generic message, whatever its class name', () => {
    const renamed = Object.assign(new Error('boom'), { name: 'LeagueNotFoundError' });

    expect(createErrorEnvelopeFromError(renamed)).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    });
  });

  it.each([
    ['a Prisma message naming a table', Object.assign(new Error('Unique constraint failed on the fields: (`email`) in table `users`'), { code: 'P2002' })],
    ['a connection error naming a host', Object.assign(new Error('connect ECONNREFUSED db.internal:5432'), { code: 'ECONNREFUSED' })],
    ['a Fastify error on a 5xx', Object.assign(new Error('Reply was already sent'), { code: 'FST_ERR_REP_ALREADY_SENT', statusCode: 500 })],
  ])('%s never reaches the client: an unhandled 5xx sends the generic message', (_label, error) => {
    expect(createErrorEnvelopeFromError(error).error.message).toBe('Something went wrong. Please try again.');
  });

  it('keeps the authored message of a 5xx thrown with a listed code', () => {
    const unavailable = Object.assign(new Error('The results feed is not configured'), { code: 'INTERNAL_ERROR', statusCode: 500 });

    expect(createErrorEnvelopeFromError(unavailable)).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'The results feed is not configured' },
    });
  });

  it('keeps the message of a 4xx with an unlisted code, since a 4xx describes the request, not the server', () => {
    const conflict = Object.assign(new Error('nope'), { code: 'SOMETHING_UNLISTED', statusCode: 409 });

    expect(createErrorEnvelopeFromError(conflict).error.message).toBe('nope');
  });

  it.each([
    ['a Prisma unique violation on a 500', Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }), 'INTERNAL_ERROR'],
    ['a refused connection on a 500', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 'INTERNAL_ERROR'],
    ['an unlisted code on a 4xx', Object.assign(new Error('nope'), { code: 'SOMETHING_UNLISTED', statusCode: 409 }), 'BAD_REQUEST'],
  ])('%s reaches the client as %s, never as the unlisted runtime code', (_label, error, code) => {
    expect(createErrorEnvelopeFromError(error).error.code).toBe(code);
  });

  it('keeps a Fastify FST_ERR_ code as it is, listed or not', () => {
    const mediaType = Object.assign(new Error('Unsupported Media Type'), { code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE', statusCode: 415 });

    expect(createErrorEnvelopeFromError(mediaType).error.code).toBe('FST_ERR_CTP_INVALID_MEDIA_TYPE');
  });
});

describe('typed error details (#3557)', () => {
  const stranded = { strandedClutchCards: [{ contestId: '00000000-0000-4000-8000-0000000000c1', name: 'Masters Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a1', sportLeagueName: 'PGA Tour' }], strandedClutchCardTotal: 1 };

  it('sends the details of a code that carries them, as its refusal was made with them', () => {
    const error = new SportCatalogError('PGA Tour would no longer offer the Clutch Card.', 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', 409, stranded);

    expect(createErrorEnvelopeFromError(error)).toEqual({ error: { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', message: error.message, details: stranded } });
  });

  it('sends a plan refusal thrown past its route with the feature it lacks', () => {
    expect(createErrorEnvelopeFromError(new PlanFeatureNotIncludedError(PlanFeature.RECORD_BOOK, RefusalOffer.SEE_PLANS)).error).toEqual({
      code: 'PLAN_FEATURE_NOT_INCLUDED', message: 'This league\'s plan does not include this.', details: { feature: PlanFeature.RECORD_BOOK, offers: RefusalOffer.SEE_PLANS },
    });
  });

  it('sends a 400\'s typed details for a code that carries them, and its validation issues for one that does not', () => {
    const invalid = Object.assign(new Error('body/name is required'), { code: 'FST_ERR_VALIDATION', statusCode: 400, validation: [{ instancePath: '/name' }] });

    expect(createErrorEnvelopeFromError(new LeagueCodeReservedError('ADMIN')).error).toMatchObject({ code: 'LEAGUE_CODE_RESERVED', details: { field: 'leagueCode' } });
    expect(createErrorEnvelopeFromError(invalid).error.details).toEqual([{ instancePath: '/name' }]);
  });

  it('sends no details for a code that carries none, nor for any error on a 5xx, whatever the error holds', () => {
    const unlisted = Object.assign(new Error('Sport league not found.'), { code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404, details: { secret: 'internal' } });
    const serverSide = Object.assign(new Error('boom'), { code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', statusCode: 500, details: stranded });

    expect(createErrorEnvelopeFromError(unlisted).error).not.toHaveProperty('details');
    expect(createErrorEnvelopeFromError(serverSide).error).not.toHaveProperty('details');
  });

  it('keeps a 400\'s validation issues as its details', () => {
    const validation = [{ instancePath: '/name', message: 'must be string' }];

    expect(createErrorEnvelopeFromError(Object.assign(new Error('body/name must be string'), { code: 'FST_ERR_VALIDATION', statusCode: 400, validation })).error.details).toEqual(validation);
  });

  it('refuses to compile a listed code made without its details, or any other code made with details', () => {
    // @ts-expect-error SPORT_LEAGUE_CLUTCH_CARD_RUNNING is made with the Clutch Cards it strands.
    const missing = new SportCatalogError('refused', 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', 409);
    // @ts-expect-error SPORT_LEAGUE_NOT_FOUND carries no details.
    const extra = new SportCatalogError('missing', 'SPORT_LEAGUE_NOT_FOUND', 404, stranded);
    // @ts-expect-error PROVIDER_SWITCH_NOT_READY's details are its state, blockers and Clutch Cards, not these alone.
    const wrong = new SportCatalogError('not ready', 'PROVIDER_SWITCH_NOT_READY', 409, stranded);

    expect([missing.details, extra.details, wrong.details]).toEqual([undefined, stranded, stranded]);
  });
});
