/**
 * The participant route handlers (#1482), called with a stand-in service:
 * the filters a list needs, the 404s for a missing participant or provider, and that an error the
 * handler does not own reaches the global error handler unchanged.
 */
import { expect } from '@jest/globals';
import { ParticipantStatus, ParticipantType, type SportLeagueParticipantProviderMapping } from '@poolmaster/shared/domain';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { createParticipantHandlers } from '../../../packages/core-api/src/modules/participants/handler';
import { ParticipantNotFoundError, ParticipantService } from '../../../packages/core-api/src/modules/participants/service';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { ParticipantFactEntryError } from '../../../packages/core-api/src/modules/participants/participant-fact-entries';
import { buildParticipant } from '../../factories';
import { stubInstance } from '../../support/stub-instance';

const AT = new Date('2026-04-10T12:00:00.000Z');
const boom = new Error('database down');
const participant = buildParticipant({
  id: 'p1',
  sportLeagueId: 'pga',
  name: 'Scottie Scheffler',
  participantType: ParticipantType.INDIVIDUAL,
  status: ParticipantStatus.ACTIVE,
  createdAt: AT,
  updatedAt: AT,
});
const PROVIDER_ROW_ID = BALLDONTLIE_TEST_PROVIDER_ID;
const mapping: SportLeagueParticipantProviderMapping = { id: 'm1', participantId: 'p1', sportLeagueId: 'pga', participantType: ParticipantType.INDIVIDUAL, providerId: PROVIDER_ROW_ID, providerName: 'BALLDONTLIE', externalId: 'x1', mappedAt: AT, createdAt: AT, updatedAt: AT };

function service(overrides: Partial<ParticipantService> = {}) {
  const defaults = {
    findById: jest.fn((id: string) => Promise.resolve(id === 'p1' ? participant : null)),
    getProviderMappings: jest.fn((..._args: unknown[]) => Promise.resolve([mapping])),
    listSportLeagueProviderMappings: jest.fn((..._args: unknown[]) => Promise.resolve([mapping])),
    delete: jest.fn((..._args: unknown[]) => Promise.resolve()),
    update: jest.fn((..._args: unknown[]) => Promise.resolve(participant)),
  } satisfies Partial<ParticipantService>;
  return Object.assign(defaults, overrides);
}
const handlersOver = (fake: ReturnType<typeof service>) => createParticipantHandlers(stubInstance(ParticipantService, fake));

describe('participant provider mappings', () => {
  it('lists a participant\'s mappings, and answers a missing participant with 404 PARTICIPANT_NOT_FOUND', async () => {
    const handlers = handlersOver(service());

    const found = await callHandler(handlers.listProviderMappings, stubRequest({ params: { id: 'p1' } }));
    const missing = await callHandler(handlers.listProviderMappings, stubRequest({ params: { id: 'nope' } }));

    expect(found.body).toMatchObject({ providerMappings: [{ providerId: PROVIDER_ROW_ID, providerName: 'BALLDONTLIE', externalId: 'x1' }] });
    expect(missing).toMatchObject({ statusCode: 404, body: { error: { code: 'PARTICIPANT_NOT_FOUND' } } });
  });

  it('lists the feed ids a provider has mapped among one sport league\'s participants, for the test data loader to match players by', async () => {
    const fake = service();

    const reply = await callHandler(handlersOver(fake).listSportLeagueProviderMappings, stubRequest({ query: { providerId: PROVIDER_ROW_ID, sportLeagueId: 'pga' } }));

    expect(fake.listSportLeagueProviderMappings).toHaveBeenCalledWith(PROVIDER_ROW_ID, 'pga');
    expect(reply.body).toMatchObject({ providerMappings: [{ participantId: 'p1', providerId: PROVIDER_ROW_ID, externalId: 'x1' }] });
  });

});

describe('participant detail, update and delete', () => {
  it('answers a participant, and a missing one with 404 PARTICIPANT_NOT_FOUND', async () => {
    const handlers = handlersOver(service());

    const found = await callHandler(handlers.getParticipant, stubRequest({ params: { id: 'p1' } }));
    const missing = await callHandler(handlers.getParticipant, stubRequest({ params: { id: 'nope' } }));

    expect(found.body).toMatchObject({ participant: { id: 'p1' } });
    expect(missing).toMatchObject({ statusCode: 404, body: { error: { code: 'PARTICIPANT_NOT_FOUND' } } });
  });

  it('passes a failure reading a participant on to the global error handler', async () => {
    const handlers = handlersOver(service({ findById: () => Promise.reject(boom) }));

    await expect(callHandler(handlers.getParticipant, stubRequest({ params: { id: 'p1' } }))).rejects.toBe(boom);
  });

  it('updates a participant, and answers a missing one with 404 PARTICIPANT_NOT_FOUND', async () => {
    const request = () => stubRequest({ params: { id: 'p1' }, body: { name: 'Scottie' }, authUser: authUser() });
    const updated = await callHandler(handlersOver(service()).updateParticipant, request());
    const missing = await callHandler(handlersOver(service({ update: () => Promise.reject(new ParticipantNotFoundError('p1')) })).updateParticipant, request());

    expect(updated.body).toMatchObject({ participant: { id: 'p1' } });
    expect(missing).toMatchObject({ statusCode: 404, body: { error: { code: 'PARTICIPANT_NOT_FOUND' } } });
  });

  it('updates a participant with the root admin\'s note passed apart from the edit, and answers a refused correction with its own status and code (#3285)', async () => {
    const update = jest.fn((..._args: unknown[]) => Promise.resolve(buildParticipant({ id: 'p1' })));
    await callHandler(handlersOver(service({ update })).updateParticipant, stubRequest({ params: { id: 'p1' }, body: { nationality: 'DEN', note: 'Official bio says Denmark.' }, authUser: authUser('admin-1') }));
    const refused = await callHandler(
      handlersOver(service({ update: () => Promise.reject(new ParticipantFactEntryError('needs a note', 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422)) })).updateParticipant,
      stubRequest({ params: { id: 'p1' }, body: { nationality: 'DEN' }, authUser: authUser('admin-1') }),
    );

    expect(update).toHaveBeenCalledWith('p1', { nationality: 'DEN' }, { userId: 'admin-1', note: 'Official bio says Denmark.' });
    expect(refused).toMatchObject({ statusCode: 422, body: { error: { code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' } } });
  });

  it('passes any other failure updating a participant on to the global error handler', async () => {
    const handlers = handlersOver(service({ update: () => Promise.reject(boom) }));

    await expect(callHandler(handlers.updateParticipant, stubRequest({ params: { id: 'p1' }, body: { name: 'X' }, authUser: authUser() }))).rejects.toBe(boom);
  });

  it('deletes a participant with 204', async () => {
    const fake = service();

    const reply = await callHandler(handlersOver(fake).deleteParticipant, stubRequest({ params: { id: 'p1' } }));

    expect(fake.delete).toHaveBeenCalledWith('p1');
    expect(reply.statusCode).toBe(204);
  });
});
