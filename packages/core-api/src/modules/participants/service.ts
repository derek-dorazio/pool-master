/**
 * ParticipantService — participant CRUD and search.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ParticipantRepository,
  ParticipantProviderMappingRepository,
  ParticipantSearchFilters,
} from '@poolmaster/shared/db';
import type {
  Participant,
  ParticipantProviderMapping,
  ParticipantType, ProviderRowRef
} from '@poolmaster/shared/domain';
import { ParticipantStatus } from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { ParticipantFactAdmin, ParticipantFactEntries } from './participant-fact-entries';

// --- Input DTOs ---

export interface CreateParticipantInput {
  sportLeagueId: string;
  ranking?: number | null;
  name: string;
  participantType: ParticipantType;
  firstName?: string;
  lastName?: string;
  shortName?: string;
  nationality?: string;
  /** The sport league's sync provider's id for the participant, mapped in the same write (#2096). */
  feedId?: string;
  /** A test participant for a test slot's field (#2096); it never takes a feed id. */
  isTestData?: boolean;
}

export interface UpdateParticipantInput {
  name?: string;
  firstName?: string;
  lastName?: string;
  shortName?: string;
  nationality?: string;
  ranking?: number | null;
  status?: Participant['status'];
}

export interface SearchParticipantsInput {
  query?: string;
  filters: ParticipantSearchFilters;
}

// --- Service ---

/** Owns participants: their reads, edits and catalog search. */
export class ParticipantService {
  constructor(
    private readonly participantRepo: ParticipantRepository,
    private readonly providerMappingRepo: ParticipantProviderMappingRepository,
    /** What follows a mapping (#2069): the mapped feed id's unmapped participant finding resolves. */
    private readonly domainEvents: Pick<DomainEvents, 'collect'>,
    private readonly now: Clock,
    /** A root admin's correction of a participant's name, nationality or status (#3285): an override of the fed value, never a write over it. */
    private readonly factEntries: Pick<ParticipantFactEntries, 'enter'>,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  async findById(id: string): Promise<Participant | null> {
    return this.participantRepo.findById(id);
  }

  /** The whole result for the query and filters — narrowed, never paged (§16). */
  async search(input: SearchParticipantsInput): Promise<Participant[]> {
    const participants = await this.participantRepo.search(input.query ?? '', input.filters);
    this.logger?.info(
      { action: 'participants.search.success', data: { query: input.query ?? '', filters: input.filters, count: participants.length } },
      'Searched participants',
    );
    return participants;
  }

  /**
   * A participant of the sport league (#2096). A provider-synced league takes exactly two shapes:
   * one with its sync provider's feed id, written with its provider mapping in one transaction, or a
   * test participant (`isTestData`), which never has a mapping. Anything else is 409
   * PARTICIPANT_FEED_ID_REQUIRED, since the sync would make a second participant beside an unmapped
   * one. A league with no feed takes a participant without a feed id, as before. 404
   * SPORT_LEAGUE_NOT_FOUND; 422 TEST_PARTICIPANT_FEED_ID for a test participant given a feed id,
   * SPORT_LEAGUE_NOT_SYNCED for a feed id in a league with no feed; 409 PARTICIPANT_FEED_ID_TAKEN for
   * a feed id the league already maps.
   */
  async create(input: CreateParticipantInput): Promise<Participant> {
    this.logger?.debug(
      { action: 'participants.create.start', data: { sportLeagueId: input.sportLeagueId, participantType: input.participantType, isTestData: input.isTestData === true } },
      'Creating participant',
    );
    const isTestData = input.isTestData === true;
    if (isTestData && input.feedId !== undefined) throw new TestParticipantFeedIdError();
    const syncProvider = await this.providerMappingRepo.findSyncProvider(input.sportLeagueId);
    if (syncProvider === undefined) throw new SportLeagueNotFoundError(input.sportLeagueId);
    if (syncProvider === null && input.feedId !== undefined) throw new SportLeagueNotSyncedError(input.sportLeagueId);
    if (syncProvider !== null && !isTestData && input.feedId === undefined) {
      this.logger?.warn(
        { action: 'participants.create.feedIdRequired', data: { sportLeagueId: input.sportLeagueId } },
        'Refused an unmapped participant in a provider-synced sport league',
      );
      throw new ParticipantFeedIdRequiredError(input.sportLeagueId);
    }
    const row = {
      sportLeagueId: input.sportLeagueId,
      ranking: input.ranking ?? null,
      name: input.name,
      participantType: input.participantType,
      firstName: input.firstName,
      lastName: input.lastName,
      shortName: input.shortName,
      nationality: input.nationality,
      status: ParticipantStatus.ACTIVE,
      isTestData,
    };
    let participant: Participant;
    try {
      participant = syncProvider === null || input.feedId === undefined
        ? await this.participantRepo.create(row)
        : await this.createMapped(row, syncProvider, input.feedId);
    } catch (error) {
      this.logger?.error(
        { action: 'participants.create.failed', err: error, data: { sportLeagueId: input.sportLeagueId, participantType: input.participantType } },
        'Participant creation failed',
      );
      throw error;
    }
    this.logger?.info(
      { action: 'participants.create.success', data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, isTestData } },
      'Created participant',
    );
    return participant;
  }

  /** The participant and its feed id's mapping together, with the mapping's follow-ups (#2069). */
  private async createMapped(row: Omit<Participant, 'id' | 'createdAt' | 'updatedAt'>, provider: ProviderRowRef, externalId: string): Promise<Participant> {
    const followUps = await this.domainEvents.collect({
      type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED,
      sportLeagueId: row.sportLeagueId,
      provider,
      externalIds: [externalId],
    });
    const created = await this.participantRepo.createWithProviderMapping(row, { providerId: provider.id, externalId }, followUps.jobs);
    if (created === null) throw new ParticipantFeedIdTakenError(externalId);
    followUps.queued();
    return created;
  }

  /**
   * A root admin's edit (#3285): the participant's short name and ranking are written as sent; its
   * name, nationality and status are entered as corrections of the fed values
   * (`ParticipantFactEntries.enter`, with its refusals), each an `AdminOverride` with the admin's note.
   */
  async update(id: string, input: UpdateParticipantInput, admin: ParticipantFactAdmin): Promise<Participant> {
    this.logger?.debug(
      {
        action: 'participants.update.start',
        data: {
          participantId: id,
          updatedFields: Object.keys(input),
        },
      },
      'Updating participant',
    );

    const existing = await this.participantRepo.findById(id);
    if (!existing) {
      this.logger?.warn(
        {
          action: 'participants.update.not_found',
          data: {
            participantId: id,
          },
        },
        'Participant update target not found',
      );
      throw new ParticipantNotFoundError(id);
    }

    try {
      const { shortName, ranking, ...facts } = input;
      await this.factEntries.enter(id, facts, admin, { sendsOtherFields: shortName !== undefined || ranking !== undefined });
      const participant = await this.participantRepo.edit(id, { ...(shortName !== undefined && { shortName }), ...(ranking !== undefined && { ranking }) });
      this.logger?.info(
        {
          action: 'participants.update.success',
          data: {
            participantId: id,
            updatedFields: Object.keys(input),
          },
        },
        'Updated participant',
      );
      return participant;
    } catch (error) {
      this.logger?.error(
        {
          action: 'participants.update.failed',
          err: error,
          data: {
            participantId: id,
            updatedFields: Object.keys(input),
          },
        },
        'Participant update failed',
      );
      throw error;
    }
  }

  /**
   * Deletes a participant no event field holds (#1400), with its provider identities. 404 PARTICIPANT_NOT_FOUND; 409 PARTICIPANT_IN_USE while any event's field,
   * in any year, has them: the field row is what scores and picks hang from.
   */
  async delete(id: string): Promise<void> {
    const fieldEntries = await this.participantRepo.deleteUnlessOnAField(id);
    if (fieldEntries === null) {
      throw new ParticipantNotFoundError(id);
    }
    if (fieldEntries > 0) {
      this.logger?.warn(
        { action: 'participants.delete.inUse', data: { participantId: id, fieldEntries } },
        'Refused to delete a participant who is on an event field',
      );
      throw new ParticipantInUseError(id, fieldEntries);
    }
    this.logger?.info({ action: 'participants.delete.success', data: { participantId: id } }, 'Deleted participant');
  }

  // --- Provider Mappings ---

  async getProviderMappings(participantId: string): Promise<ParticipantProviderMapping[]> {
    return this.providerMappingRepo.findByParticipant(participantId);
  }

  /**
   * Every identity a provider has for a sport league's participants (#1853): how the Load test
   * data run finds the participant a test player's feed id is already mapped to in that league,
   * so it never makes a second one beside the sync's.
   */
  async listSportLeagueProviderMappings(providerId: string, sportLeagueId: string): Promise<ParticipantProviderMapping[]> {
    const mappings = await this.providerMappingRepo.findByProviderAndSportLeague(providerId, sportLeagueId);
    this.logger?.info(
      { action: 'participants.service.listSportLeagueProviderMappings.success', data: { providerId, sportLeagueId, count: mappings.length } },
      'Listed a provider\'s participant identities in a sport league',
    );
    return mappings;
  }

  /**
   * A root admin binding a provider identity to this participant by hand — how a competitor
   * the provider could not match gets their synced data. An identity already bound to another
   * of the participant's sport league moves here. `providerId` is the Provider row's id: 404
   * PROVIDER_NOT_FOUND for one with no row.
   */
  async bindProviderMapping(
    participantId: string,
    providerId: string,
    externalId: string,
  ): Promise<ParticipantProviderMapping> {
    const participant = await this.participantRepo.findById(participantId);
    if (!participant) {
      throw new ParticipantNotFoundError(participantId);
    }
    if (participant.isTestData) throw new TestParticipantFeedIdError();
    const provider = await this.providerMappingRepo.findProvider(providerId);
    if (provider === null) throw this.providerNotFound(participantId, providerId);
    const followUps = await this.domainEvents.collect({
      type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED,
      sportLeagueId: participant.sportLeagueId,
      provider,
      externalIds: [externalId],
    });
    const mapping = await this.providerMappingRepo.bind({
      participantId,
      sportLeagueId: participant.sportLeagueId,
      participantType: participant.participantType,
      providerId,
      externalId,
      mappedAt: this.now(),
    }, followUps.jobs);
    // The row was read above; one removed since is refused the same way.
    if (!mapping) throw this.providerNotFound(participantId, providerId);
    followUps.queued();
    this.logger?.info(
      { action: 'participants.service.bindProviderMapping.success', data: { participantId, providerId, externalId } },
      'Bound provider identity to participant',
    );
    return mapping;
  }

  private providerNotFound(participantId: string, providerId: string): ProviderNotFoundError {
    this.logger?.warn(
      { action: 'participants.service.bindProviderMapping.providerNotFound', data: { participantId, providerId } },
      'Refused to bind a provider identity of an unknown provider',
    );
    return new ProviderNotFoundError(providerId);
  }
}

export class ParticipantNotFoundError extends Error {
  readonly code: ApiErrorCode = 'PARTICIPANT_NOT_FOUND';
  readonly statusCode = 404;

  constructor(participantId: string) {
    super(`Participant not found: ${participantId}`);
    this.name = 'ParticipantNotFoundError';
  }
}

export class ProviderNotFoundError extends Error {
  readonly code: ApiErrorCode = 'PROVIDER_NOT_FOUND';
  readonly statusCode = 404;

  constructor(providerId: string) {
    super(`Provider not found: ${providerId}`);
    this.name = 'ProviderNotFoundError';
  }
}

export class ParticipantInUseError extends Error {
  readonly code: ApiErrorCode = 'PARTICIPANT_IN_USE';
  readonly statusCode = 409;

  constructor(participantId: string, fieldEntries: number) {
    super(`Participant ${participantId} is on ${fieldEntries} event ${fieldEntries === 1 ? 'field' : 'fields'}, so they cannot be deleted.`);
    this.name = 'ParticipantInUseError';
  }
}

/** 409: a provider-synced league takes a participant only with its feed id, or as a test participant (#2096). */
class ParticipantFeedIdRequiredError extends Error {
  readonly code: ApiErrorCode = 'PARTICIPANT_FEED_ID_REQUIRED';
  readonly statusCode = 409;

  constructor(sportLeagueId: string) {
    super(`Sport league ${sportLeagueId} is provider-synced: a participant needs its provider's feed id, or must be a test participant.`);
    this.name = 'ParticipantFeedIdRequiredError';
  }
}

/** 409: another participant of the league already holds the feed id (#2096). */
class ParticipantFeedIdTakenError extends Error {
  readonly code: ApiErrorCode = 'PARTICIPANT_FEED_ID_TAKEN';
  readonly statusCode = 409;

  constructor(externalId: string) {
    super(`Another participant of the sport league already has feed id ${externalId}.`);
    this.name = 'ParticipantFeedIdTakenError';
  }
}

/** 422: a test participant never has a provider mapping (#2096). */
class TestParticipantFeedIdError extends Error {
  readonly code: ApiErrorCode = 'TEST_PARTICIPANT_FEED_ID';
  readonly statusCode = 422;

  constructor() {
    super('A test participant never has a provider feed id.');
    this.name = 'TestParticipantFeedIdError';
  }
}

class SportLeagueNotFoundError extends Error {
  readonly code: ApiErrorCode = 'SPORT_LEAGUE_NOT_FOUND';
  readonly statusCode = 404;

  constructor(sportLeagueId: string) {
    super(`Sport league ${sportLeagueId} was not found.`);
    this.name = 'SportLeagueNotFoundError';
  }
}

/** 422: a feed id names a participant at the league's sync provider, and this league has none (#2096). */
class SportLeagueNotSyncedError extends Error {
  readonly code: ApiErrorCode = 'SPORT_LEAGUE_NOT_SYNCED';
  readonly statusCode = 422;

  constructor(sportLeagueId: string) {
    super(`Sport league ${sportLeagueId} has no feed, so a participant of it has no feed id.`);
    this.name = 'SportLeagueNotSyncedError';
  }
}
