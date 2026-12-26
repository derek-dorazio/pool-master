/**
 * ParticipantService — participant CRUD and search.
 */

import { participantNamesChangedOf } from './participant-names-changed';
import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type {
  SportLeagueParticipantRepository,
  SportLeagueParticipantProviderMappingRepository,
} from '@poolmaster/shared/db';
import type {
  SportLeagueParticipant,
  SportLeagueParticipantProviderMapping,
} from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import { DomainEventType, type DomainEvents } from '../domain-events';
import type { ParticipantFactAdmin, ParticipantFactEntries } from './participant-fact-entries';

// --- Input DTOs ---

export interface UpdateParticipantInput {
  name?: string;
  firstName?: string;
  lastName?: string;
  shortName?: string;
  nationality?: string;
  ranking?: number | null;
  status?: SportLeagueParticipant['status'];
}

// --- Service ---

/** Owns participants: their reads, edits and catalog search. */
export class ParticipantService {
  constructor(
    private readonly participantRepo: SportLeagueParticipantRepository,
    private readonly providerMappingRepo: SportLeagueParticipantProviderMappingRepository,
    /** What follows a mapping (#2069): the mapped feed id's unmapped participant finding resolves. */
    private readonly domainEvents: Pick<DomainEvents, 'collect'>,
    private readonly now: Clock,
    /** A root admin's correction of a participant's name, nationality or status (#3285): an override of the fed value, never a write over it. */
    private readonly factEntries: Pick<ParticipantFactEntries, 'enter'>,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  /**
   * The participant an id names: what the participant read answers any signed-in user with, and
   * the check before a root admin lists its provider identities or links a finding to it. Null when
   * there is none.
   */
  async findById(id: string): Promise<SportLeagueParticipant | null> {
    return this.participantRepo.findById(id);
  }

  /**
   * A root admin's edit (#3285): the participant's short name and ranking are written as sent; its
   * name, nationality and status are entered as corrections of the fed values
   * (`ParticipantFactEntries.enter`, with its refusals), each an `AdminOverride` with the admin's note.
   */
  async update(id: string, input: UpdateParticipantInput, admin: ParticipantFactAdmin): Promise<SportLeagueParticipant> {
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
      // A new short name moves the boards that show it (#3910); a ranking moves none.
      const namesChanged = participantNamesChangedOf([{ participantId: id, values: { ...(shortName !== undefined && shortName !== (existing.shortName ?? null) && { shortName }) } }]);
      const followUps = namesChanged === null ? null : await this.domainEvents.collect(namesChanged);
      const participant = await this.participantRepo.edit(id, { ...(shortName !== undefined && { shortName }), ...(ranking !== undefined && { ranking }) }, followUps?.jobs ?? []);
      followUps?.queued();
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

  /**
   * How each provider knows one participant, for the root admin's look at what its synced data is
   * matched by.
   * Don't use for: every identity in a sport league. Use `listSportLeagueProviderMappings`.
   */
  async getProviderMappings(participantId: string): Promise<SportLeagueParticipantProviderMapping[]> {
    return this.providerMappingRepo.findByParticipant(participantId);
  }

  /**
   * Every identity a provider has for a sport league's participants (#1853): how the Load test
   * data run finds the participant a test player's feed id is already mapped to in that league,
   * so it never makes a second one beside the sync's.
   * Don't use for: one participant's identities. Use `getProviderMappings`.
   */
  async listSportLeagueProviderMappings(providerId: string, sportLeagueId: string): Promise<SportLeagueParticipantProviderMapping[]> {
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
  ): Promise<SportLeagueParticipantProviderMapping> {
    const participant = await this.participantRepo.findById(participantId);
    if (!participant) {
      throw new ParticipantNotFoundError(participantId);
    }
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

class ProviderNotFoundError extends Error {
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
