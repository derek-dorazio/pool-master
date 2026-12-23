/**
 * Participants module — registers participant search and CRUD routes.
 */

import type { FastifyInstance } from 'fastify';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/participants.dto';
import type { ParticipantService } from './service';
import { createParticipantHandlers } from './handler';
import type { EventFieldCache } from '../events/event-field-cache';
import { AccessRole } from '../../plugins/route-access';

export interface ParticipantsModuleOptions {
  participantService: ParticipantService;
  /** The app's one event field cache (#1163): a write here forgets what it changed. */
  eventFieldCache: EventFieldCache;
}

export function participantsModule(fastify: FastifyInstance, opts: ParticipantsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handler = createParticipantHandlers(opts.participantService);

  // A write here changes what every event's field shows of a participant (#1163): its name
  // or status. Rare enough to forget every event field this container read.
  fastify.addHook('onSend', async (request, _reply, payload) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') opts.eventFieldCache.clear();
    return payload;
  });

  // --- Search / List ---

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'List participants',
      description:
        'The participant catalog, narrowed by text and filters and never paged. `sportLeagueId` or a `q` of at least 3 characters is required, so the list never reads every sport league\'s catalog: 400 SEARCH_TERM_REQUIRED otherwise. '
        + 'It includes test participants (#2096), which no roster lists: the test-data loader finds its earlier ones here by name. '
        + 'Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise): a league reads an event\'s field by the event, never the catalog (#1348).',
      operationId: 'listParticipants',
      querystring: schemaRef('ParticipantListQuery'),
      response: {
        200: schemaRef('ParticipantListResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.searchParticipants,
  });

  fastify.get('/provider-mappings', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'List a provider\'s identities for a sport league\'s participants',
      description: 'Every identity one provider has for the participants of one sport league, by external id, never paged: how the Load test data run finds the participant a test player\'s feed id already belongs to in that league, so it never makes a second one beside the sync\'s (#1853). Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise).',
      operationId: 'listSportLeagueProviderMappings',
      querystring: schemaRef('SportLeagueProviderMappingListQuery'),
      response: {
        200: schemaRef('ParticipantProviderMappingListResponse'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.listSportLeagueProviderMappings,
  });

  // --- CRUD ---

  fastify.get('/:id', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: ['Participants'],
      summary: 'Get a participant by ID',
      description:
        'Returns participant detail for the target participant identifier.',
      operationId: 'getParticipant',
      response: {
        200: schemaRef('ParticipantResponse'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.getParticipant,
  });

  fastify.post('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'Create a participant',
      description:
        'Creates a participant of a sport league. A provider-synced league takes one with its sync provider\'s feed id, written with its provider mapping in one transaction, or a test participant (isTestData) for a test event\'s field; anything else is 409 PARTICIPANT_FEED_ID_REQUIRED, since the sync would make a second participant beside an unmapped one. A league with no feed takes one without a feed id. '
        + '404 SPORT_LEAGUE_NOT_FOUND; 409 PARTICIPANT_FEED_ID_TAKEN; 422 TEST_PARTICIPANT_FEED_ID for a test participant given a feed id, SPORT_LEAGUE_NOT_SYNCED for a feed id in a league with no feed. Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise).',
      operationId: 'createParticipant',
      body: schemaRef('CreateParticipantRequest'),
      response: {
        201: schemaRef('ParticipantResponse'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.createParticipant,
  });

  fastify.patch('/:id', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'Update a participant',
      description:
        'Updates a participant. Its short name and ranking are written as sent. Its name (with first and last names), nationality and status are a root admin\'s corrections of what the feed writes (#3285): each sent value that differs is recorded as an AdminOverride on the participant with the note, and the feed\'s differing value is held out until it agrees or the override is removed (removeAdminOverride). '
        + '422 ADMIN_OVERRIDE_NOTE_REQUIRED when a name, nationality or status is sent without a note; 409 ADMIN_OVERRIDE_SAME_AS_FEED when every one sent is the value the participant already holds, and nothing is written. Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise).',
      operationId: 'updateParticipant',
      response: {
        200: schemaRef('ParticipantResponse'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
      body: schemaRef('UpdateParticipantRequest'),
    },
    handler: handler.updateParticipant,
  });

  fastify.delete('/:id', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'Delete a participant',
      description:
        'Deletes a participant no event field holds, with their provider identities. '
        + '409 PARTICIPANT_IN_USE while any event\'s field, in any year, has them: remove them from the field, or delete the event, first. '
        + 'Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise).',
      operationId: 'deleteParticipant',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      response: {
        204: { type: 'null' },
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.deleteParticipant,
  });

  fastify.get('/:id/provider-mappings', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'List a participant\'s provider identities',
      description: 'How each provider knows the participant — the identities synced data is matched by. Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise).',
      operationId: 'listParticipantProviderMappings',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      response: {
        200: schemaRef('ParticipantProviderMappingListResponse'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.listProviderMappings,
  });

  fastify.post('/:id/provider-mappings', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Participants'],
      summary: 'Bind a provider identity to a participant',
      description: 'How a competitor the provider could not match (listUnmappedProviderParticipants) gets their synced data: binds the provider\'s identifier to this participant with MANUAL confidence. An identity already bound to another participant moves here. 422 TEST_PARTICIPANT_FEED_ID for a test participant, which never has one. Root admin only.',
      operationId: 'bindParticipantProviderMapping',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      body: schemaRef('BindParticipantProviderMappingRequest'),
      response: {
        200: schemaRef('ParticipantProviderMappingResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handler.bindProviderMapping,
  });
}
