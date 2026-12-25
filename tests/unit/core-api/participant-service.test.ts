import { BackgroundJobType } from '@poolmaster/shared/domain';
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { expect } from '@jest/globals';
import { ParticipantService } from '../../../packages/core-api/src/modules/participants/service';
import { fakeParticipantProviderMappingRepo, fakeParticipantRepo } from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';

// ParticipantService's reads, its update, and how it reports a store failure on a write.

const PARTICIPANT = { id: 'participant-1', sportLeagueId: 'league-1', name: 'Scottie Scheffler' };


/** A root admin writes participants and their mappings through the admin routes (#3414). */
const ADMIN_ROUTES = viaAdmin();


/** No name, nationality or status is entered by these edits: the entries of those are `participant-fact-entries`' tests. */
const noFactEntries = () => ({ enter: jest.fn().mockResolvedValue(undefined) });
const ADMIN = { userId: 'admin-1', note: null };

describe('ParticipantService reads', () => {
  it('reads a participant by id straight from the store', async () => {
    const participants = fakeParticipantRepo({ findById: jest.fn().mockResolvedValue(PARTICIPANT) });
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries()), ADMIN_ROUTES);

    await expect(service.findById('participant-1')).resolves.toBe(PARTICIPANT);
  });

  it('lists a participant\'s provider mappings', async () => {
    const mapping = { participantId: 'participant-1', providerId: 'feed', externalId: 'ext-9' };
    const mappings = fakeParticipantProviderMappingRepo({ findByParticipant: jest.fn().mockResolvedValue([mapping]) });
    const service = calledVia(new ParticipantService(fakeParticipantRepo(), mappings, testDomainEvents(), () => new Date(), noFactEntries()), ADMIN_ROUTES);

    await expect(service.getProviderMappings('participant-1')).resolves.toEqual([mapping]);
  });

  it('lists the feed ids one provider has mapped among one sport league\'s participants', async () => {
    const mapping = { participantId: 'participant-1', providerId: 'feed', externalId: 'ext-9' };
    const mappings = fakeParticipantProviderMappingRepo({ findByProviderAndSportLeague: jest.fn().mockResolvedValue([mapping]) });
    const service = calledVia(new ParticipantService(fakeParticipantRepo(), mappings, testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.listSportLeagueProviderMappings('feed', 'league-1')).resolves.toEqual([mapping]);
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
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), factEntries, fakeLogger()), ADMIN_ROUTES);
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
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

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
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), logger), ADMIN_ROUTES);

    await expect(service.update('participant-1', { shortName: 'x' }, ADMIN)).rejects.toThrow('constraint violated');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'participants.update.failed' }), expect.any(String));
  });

});

describe('ParticipantService delete (#1400)', () => {
  it('deletes a participant no event field holds', async () => {
    const participants = fakeParticipantRepo();
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.delete('participant-1')).resolves.toBeUndefined();

    expect(participants.deleteUnlessOnAField).toHaveBeenCalledWith('participant-1');
  });

  it('refuses with 409 PARTICIPANT_IN_USE when the locked count finds them on an event field', async () => {
    const participants = fakeParticipantRepo({ deleteUnlessOnAField: jest.fn().mockResolvedValue(2) });
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.delete('participant-1')).rejects.toMatchObject({ code: 'PARTICIPANT_IN_USE', statusCode: 409 });
  });

  it('answers 404 PARTICIPANT_NOT_FOUND for an unknown participant', async () => {
    const participants = fakeParticipantRepo({ deleteUnlessOnAField: jest.fn().mockResolvedValue(null) });
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.delete('participant-9')).rejects.toMatchObject({ code: 'PARTICIPANT_NOT_FOUND', statusCode: 404 });
  });
});
