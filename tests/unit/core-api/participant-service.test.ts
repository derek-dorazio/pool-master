import { BackgroundJobType, ProviderCode } from '@poolmaster/shared/domain';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { expect } from '@jest/globals';
import { ParticipantService, type ParticipantServiceDeps } from '../../../packages/core-api/src/modules/participants/service';
import { fakeParticipantProviderMappingRepo, fakeParticipantRepo } from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';

// ParticipantService's reads, its update, and how it reports a store failure on a write.

const PARTICIPANT = { id: 'participant-1', sportLeagueId: 'league-1', name: 'Scottie Scheffler' };


/** A root admin writes participants and their mappings through the admin routes (#3414). */
const ADMIN_ROUTES = viaAdmin();


/** No name, nationality or status is entered by these edits: the entries of those are `participant-fact-entries`' tests. */
const noFactEntries = () => ({ enter: jest.fn().mockResolvedValue(undefined) });
const ADMIN = { userId: 'admin-1', note: null };
const PROVIDER_ROW = { id: 'feed', code: ProviderCode.BALLDONTLIE, name: 'BALLDONTLIE' };

/** The service over these ports; a participant is on no event field and every provider is BALLDONTLIE unless a test says otherwise. */
function serviceOver(overrides: Partial<ParticipantServiceDeps> = {}): ParticipantService {
  return calledVia(new ParticipantService({
    participants: fakeParticipantRepo(),
    mappings: fakeParticipantProviderMappingRepo(),
    providers: { findById: jest.fn().mockResolvedValue(PROVIDER_ROW), findNames: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, PROVIDER_ROW.name]))) },
    fields: { countByParticipant: jest.fn().mockResolvedValue(0) },
    adminOverrides: { deleteOfParticipant: jest.fn().mockResolvedValue(undefined) },
    domainEvents: testDomainEvents(),
    now: () => new Date(),
    factEntries: noFactEntries(),
    ...overrides,
  }), ADMIN_ROUTES);
}

describe('ParticipantService reads', () => {
  it('reads a participant by id straight from the store', async () => {
    const participants = fakeParticipantRepo({ findById: jest.fn().mockResolvedValue(PARTICIPANT) });
    const service = serviceOver({ participants });

    await expect(service.findById('participant-1')).resolves.toBe(PARTICIPANT);
  });

  it('lists a participant\'s provider mappings, each with its provider\'s name', async () => {
    const mapping = { participantId: 'participant-1', providerId: 'feed', externalId: 'ext-9' };
    const mappings = fakeParticipantProviderMappingRepo({ findByParticipant: jest.fn().mockResolvedValue([mapping]) });
    const service = serviceOver({ mappings });

    await expect(service.getProviderMappings('participant-1')).resolves.toEqual([{ ...mapping, providerName: 'BALLDONTLIE' }]);
  });

  it('lists the feed ids one provider has mapped among one sport league\'s participants, each with its provider\'s name', async () => {
    const mapping = { participantId: 'participant-1', providerId: 'feed', externalId: 'ext-9' };
    const mappings = fakeParticipantProviderMappingRepo({ findByProviderAndSportLeague: jest.fn().mockResolvedValue([mapping]) });
    const service = serviceOver({ mappings, logger: fakeLogger() });

    await expect(service.listSportLeagueProviderMappings('feed', 'league-1')).resolves.toEqual([{ ...mapping, providerName: 'BALLDONTLIE' }]);
    expect(mappings.findByProviderAndSportLeague).toHaveBeenCalledWith('feed', 'league-1');
  });
});

describe('ParticipantService writes', () => {
  it('writes the short name and ranking as sent, and enters the name as a correction rather than writing it over the feed', async () => {
    const participants = fakeParticipantRepo({
      findById: jest.fn().mockResolvedValue(PARTICIPANT),
      edit: jest.fn().mockResolvedValue({ ...PARTICIPANT, shortName: 'Scheffler' }),
    });
    const factEntries = noFactEntries();
    const service = serviceOver({ participants, factEntries, logger: fakeLogger() });
    const admin = { userId: 'admin-1', note: 'Feed misspells it' };

    await expect(service.update('participant-1', { name: 'S. Scheffler', shortName: 'Scheffler', ranking: 1 }, admin)).resolves.toMatchObject({ shortName: 'Scheffler' });
    expect(participants.edit).toHaveBeenCalledWith('participant-1', { shortName: 'Scheffler', ranking: 1 }, [expect.objectContaining({ type: BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS, payload: { participantIds: ['participant-1'] } })]);
    expect(factEntries.enter).toHaveBeenCalledWith('participant-1', { name: 'S. Scheffler' }, admin, { sendsOtherFields: true });
  });

  it('queues nothing for the boards when an edit moves only the ranking, or sends the short name the participant holds, since no board shows a new name (#3910)', async () => {
    const participants = fakeParticipantRepo({
      findById: jest.fn().mockResolvedValue({ ...PARTICIPANT, shortName: 'Scheffler' }),
      edit: jest.fn().mockResolvedValue({ ...PARTICIPANT, shortName: 'Scheffler' }),
    });
    const service = serviceOver({ participants, logger: fakeLogger() });

    await service.update('participant-1', { ranking: 2 }, ADMIN);
    await service.update('participant-1', { shortName: 'Scheffler' }, ADMIN);

    expect(participants.edit).toHaveBeenNthCalledWith(1, 'participant-1', { ranking: 2 }, []);
    expect(participants.edit).toHaveBeenNthCalledWith(2, 'participant-1', { shortName: 'Scheffler' }, []);
  });

  it('logs and rethrows a store failure on update rather than reporting success', async () => {
    const logger = fakeLogger();
    const participants = fakeParticipantRepo({
      findById: jest.fn().mockResolvedValue(PARTICIPANT),
      edit: jest.fn().mockRejectedValue(new Error('constraint violated')),
    });
    const service = serviceOver({ participants, logger });

    await expect(service.update('participant-1', { shortName: 'x' }, ADMIN)).rejects.toThrow('constraint violated');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'participants.update.failed' }), expect.any(String));
  });

});

describe('ParticipantService delete (#1400)', () => {
  /** A delete's service, with its steps in the order it takes them, of a participant on this many event fields. */
  function deleting({ exists = true, fieldEntries = 0 }: { exists?: boolean; fieldEntries?: number } = {}) {
    const steps: string[] = [];
    const service = serviceOver({
      participants: fakeParticipantRepo({
        lockForDelete: jest.fn(async () => { steps.push('lock'); return exists; }),
        delete: jest.fn(async () => { steps.push('delete participant'); }),
      }),
      fields: { countByParticipant: jest.fn(async () => { steps.push('count fields'); return fieldEntries; }) },
      adminOverrides: { deleteOfParticipant: jest.fn(async () => { steps.push('delete overrides'); }) },
      logger: fakeLogger(),
    });
    return { service, steps };
  }

  it('deletes a participant no event field holds, its row locked before the fields are counted and its overrides removed before it', async () => {
    const { service, steps } = deleting();

    await expect(service.delete('participant-1')).resolves.toBeUndefined();

    expect(steps).toEqual(['lock', 'count fields', 'delete overrides', 'delete participant']);
  });

  it('refuses with 409 PARTICIPANT_IN_USE when the locked count finds them on an event field, deleting nothing', async () => {
    const { service, steps } = deleting({ fieldEntries: 2 });

    await expect(service.delete('participant-1')).rejects.toMatchObject({ code: 'PARTICIPANT_IN_USE', statusCode: 409 });
    expect(steps).toEqual(['lock', 'count fields']);
  });

  it('answers 404 PARTICIPANT_NOT_FOUND for an unknown participant, deleting nothing', async () => {
    const { service, steps } = deleting({ exists: false });

    await expect(service.delete('participant-9')).rejects.toMatchObject({ code: 'PARTICIPANT_NOT_FOUND', statusCode: 404 });
    expect(steps).toEqual(['lock']);
  });
});
