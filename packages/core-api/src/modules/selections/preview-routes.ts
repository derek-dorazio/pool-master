import type { FastifyInstance } from 'fastify';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { leagueFromPath, leagueScope, type LeagueScopedModuleOptions } from '../leagues/permissions';
import { createPickPreviewHandlers } from './preview-handler';
import type { PredictionService } from './prediction-service';
import type { SelectionService } from './service';
import { AccessRole } from '../../plugins/route-access';

const PREVIEW_WRITES_NOTHING = 'It writes nothing: no contest, entry or pick is created, and the trial picks are only read back.';

/**
 * The member pick screen for a contest setup before it is saved (#1612), for a league's
 * commissioners while they create or edit a contest. Both routes are POST because the setup and
 * the trial picks are a body; neither writes.
 */
export interface PickPreviewModuleOptions extends LeagueScopedModuleOptions {
  /** The app's one selection and prediction services: the preview only reads through them. */
  selectionService: SelectionService;
  predictionService: PredictionService;
}

export function pickPreviewModule(fastify: FastifyInstance, opts: PickPreviewModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const membershipRepo = opts.leagueMemberships;
  const handlers = createPickPreviewHandlers(opts.selectionService, opts.predictionService);

  fastify.post('/roster', {
    schema: {
      tags: ['Selections'],
      summary: 'Preview a roster setup\'s pick screen',
      description:
        `The pick screen a tiered or budget setup gives members, from the setup's rules as the form holds them, unsaved, and the event's real field, tiers and prices: the field grouped as the rules group it, with the trial picks marked after the tapped row (\`change\`) is taken on them by the rule an entry's tap follows (the picks that stand are \`sportEventParticipantIds\`; a tap that rule refuses changes nothing), whether they make a lineup an entry could submit, and a budget setup's spend against the event's salary cap. ${PREVIEW_WRITES_NOTHING} Commissioners of the league only (root admins bypass). 404 SPORT_EVENT_NOT_FOUND for an unknown event, or a draft one unless the caller is a root admin; 422 PARTICIPANT_NOT_IN_EVENT for a trial pick or a tapped row outside its field; 409 CONTEST_EVENT_NOT_PRICED for a budget setup on an event whose field was never priced.`,
      operationId: 'previewRosterPicks',
      body: schemaRef('RosterPickPreviewRequest'),
      response: {
        200: schemaRef('RosterPickPreviewResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    changesNothing: true,
    handler: handlers.previewRosterPicks,
  });

  fastify.post('/games', {
    schema: {
      tags: ['Selections'],
      summary: 'Preview a game setup\'s pick screen',
      description:
        `The pick screen a pick'em, bracket or survivor setup gives members, from the setup's rules as the form holds them, unsaved, and the event's real games and lines: the games an entry would pick, each locked as it would be once the contest opens, with the trial picks resolved as an entry's would be. A bracket's later games hold the teams the earlier trial picks put there, and a trial pick that no longer follows is dropped, and so is a confidence value the setup's mode does not take (a saved entry is refused for one instead). ${PREVIEW_WRITES_NOTHING} Commissioners of the league only (root admins bypass). 404 SPORT_EVENT_NOT_FOUND for an unknown event, or a draft one unless the caller is a root admin; 404 PREDICTION_GAME_NOT_FOUND for a trial pick on a game the setup does not pick.`,
      operationId: 'previewGamePicks',
      body: schemaRef('GamePickPreviewRequest'),
      response: {
        200: schemaRef('GamePickPreviewResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    changesNothing: true,
    handler: handlers.previewGamePicks,
  });
}
