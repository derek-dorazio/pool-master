import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { testDomainEvents } from '../../support/domain-events';
import { expect } from '@jest/globals';
import { ParticipantService } from '../../../packages/core-api/src/modules/participants/service';
import { fakeParticipantProviderMappingRepo, fakeParticipantRepo } from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';
import { ProviderCode, type ProviderRowRef } from '@poolmaster/shared/domain';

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

  it('searches with an empty query when none is given, so the filters alone narrow the list', async () => {
    const participants = fakeParticipantRepo({ search: jest.fn().mockResolvedValue([PARTICIPANT]) });
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.search({ filters: { sportLeagueId: 'league-1' } })).resolves.toEqual([PARTICIPANT]);
    expect(participants.search).toHaveBeenCalledWith('', { sportLeagueId: 'league-1' });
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
    expect(participants.edit).toHaveBeenCalledWith('participant-1', { shortName: 'Scheffler', ranking: 1 });
    expect(factEntries.enter).toHaveBeenCalledWith('participant-1', { name: 'S. Scheffler' }, admin, { sendsOtherFields: true });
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

  it('logs and rethrows a store failure on create rather than reporting success', async () => {
    const logger = fakeLogger();
    const participants = fakeParticipantRepo({ create: jest.fn().mockRejectedValue(new Error('duplicate')) });
    const service = calledVia(new ParticipantService(participants, fakeParticipantProviderMappingRepo(), testDomainEvents(), () => new Date(), noFactEntries(), logger), ADMIN_ROUTES);

    await expect(service.create({ sportLeagueId: 'league-1', name: 'x', participantType: 'INDIVIDUAL' }))
      .rejects.toThrow('duplicate');
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'participants.create.failed' }), expect.any(String));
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

// #2096 — a provider-synced league takes a participant with its sync provider's feed id, written
// with the mapping, or a test participant; nothing else, since the sync would make a duplicate.
describe('ParticipantService create in a provider-synced sport league (#2096)', () => {
  const SYNC_PROVIDER_ROW_ID = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
  const NEW_PLAYER = { sportLeagueId: 'league-1', name: 'Avery Hart', participantType: 'INDIVIDUAL' as const };

  const SYNC_PROVIDER = { id: SYNC_PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE };

  function syncedService(syncProvider: ProviderRowRef | null = SYNC_PROVIDER) {
    const participants = fakeParticipantRepo();
    const mappings = fakeParticipantProviderMappingRepo({ findSyncProvider: jest.fn().mockResolvedValue(syncProvider) });
    return { service: calledVia(new ParticipantService(participants, mappings, testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES), participants };
  }

  it('refuses a participant with no feed id with 409 PARTICIPANT_FEED_ID_REQUIRED, writing nothing', async () => {
    const { service, participants } = syncedService();

    await expect(service.create(NEW_PLAYER)).rejects.toMatchObject({ code: 'PARTICIPANT_FEED_ID_REQUIRED', statusCode: 409 });
    expect(participants.create).not.toHaveBeenCalled();
    expect(participants.createWithProviderMapping).not.toHaveBeenCalled();
  });

  it('writes a participant given the sync provider\'s feed id together with its mapping at that provider, and the job that resolves its unmapped finding', async () => {
    const { service, participants } = syncedService();

    await service.create({ ...NEW_PLAYER, feedId: 'player-41' });

    expect(participants.create).not.toHaveBeenCalled();
    expect(participants.createWithProviderMapping).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Avery Hart', isTestData: false }),
      { providerId: SYNC_PROVIDER_ROW_ID, externalId: 'player-41' },
      [expect.objectContaining({ type: 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', payload: { sportLeagueId: 'league-1', provider: SYNC_PROVIDER, externalIds: ['player-41'] } })],
    );
  });

  it('refuses a feed id another participant of the league already holds with 409 PARTICIPANT_FEED_ID_TAKEN', async () => {
    const { service, participants } = syncedService();
    (participants.createWithProviderMapping as jest.Mock).mockResolvedValue(null);

    await expect(service.create({ ...NEW_PLAYER, feedId: 'player-41' })).rejects.toMatchObject({ code: 'PARTICIPANT_FEED_ID_TAKEN', statusCode: 409 });
  });

  it('writes a test participant with no feed id and no mapping', async () => {
    const { service, participants } = syncedService();

    await service.create({ ...NEW_PLAYER, isTestData: true });

    expect(participants.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Avery Hart', isTestData: true }));
    expect(participants.createWithProviderMapping).not.toHaveBeenCalled();
  });

  it('refuses a test participant given a feed id with 422 TEST_PARTICIPANT_FEED_ID, before reading the league', async () => {
    const { service, participants } = syncedService();

    await expect(service.create({ ...NEW_PLAYER, isTestData: true, feedId: 'player-41' })).rejects.toMatchObject({ code: 'TEST_PARTICIPANT_FEED_ID', statusCode: 422 });
    expect(participants.create).not.toHaveBeenCalled();
  });

  it('takes a participant with no feed id in a league with no feed, as before, and refuses a feed id there with 422 SPORT_LEAGUE_NOT_SYNCED', async () => {
    const { service, participants } = syncedService(null);

    await service.create(NEW_PLAYER);
    await expect(service.create({ ...NEW_PLAYER, feedId: 'player-41' })).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });

    expect(participants.create).toHaveBeenCalledTimes(1);
    expect(participants.create).toHaveBeenCalledWith(expect.objectContaining({ isTestData: false }));
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND for a sport league that does not exist', async () => {
    const mappings = fakeParticipantProviderMappingRepo({ findSyncProvider: jest.fn().mockResolvedValue(undefined) });
    const service = calledVia(new ParticipantService(fakeParticipantRepo(), mappings, testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.create(NEW_PLAYER)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });

  it('refuses to bind a feed id to a test participant with 422 TEST_PARTICIPANT_FEED_ID, binding nothing', async () => {
    const participants = fakeParticipantRepo({ findById: jest.fn().mockResolvedValue({ ...PARTICIPANT, isTestData: true }) });
    const mappings = fakeParticipantProviderMappingRepo();
    const service = calledVia(new ParticipantService(participants, mappings, testDomainEvents(), () => new Date(), noFactEntries(), fakeLogger()), ADMIN_ROUTES);

    await expect(service.bindProviderMapping('participant-1', SYNC_PROVIDER_ROW_ID, 'player-41')).rejects.toMatchObject({ code: 'TEST_PARTICIPANT_FEED_ID', statusCode: 422 });
    expect(mappings.bind).not.toHaveBeenCalled();
  });
});
