/**
 * Tier and pricing profiles (#1844): the platform-level definitions each sport league names one
 * of. Mounted at /api/v1/tier-profiles and /api/v1/pricing-profiles, the scoring profiles
 * (#2027) at /api/v1/scoring-profiles, the rating profiles (#2028) at /api/v1/rating-profiles, and
 * the points and championship profiles (#2483) at /api/v1/points-profiles and /api/v1/championship-profiles.
 * Root admin only.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  PlatformChampionshipProfileListResponse,
  PlatformPointsProfileListResponse,
  PlatformPricingProfileListResponse,
  PlatformPricingProfileResponse,
  PlatformPricingProfileWriteRequest,
  PlatformRatingProfileListResponse,
  PlatformLockProfileListResponse,
  PlatformScoringProfileListResponse,
  PlatformTierProfileListResponse,
  PlatformTierProfileResponse,
  PlatformTierProfileWriteRequest,
} from '@poolmaster/shared/dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/profiles.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { errorResponses, schemaComponentsPlugin } from '../../plugins/schema-components';
import { toPlatformChampionshipProfileDto, toPlatformLockProfileDto, toPlatformPointsProfileDto, toPlatformPricingProfileDto, toPlatformRatingProfileDto, toPlatformScoringProfileDto, toPlatformTierProfileDto } from '../../mappers';
import type { PlatformChampionshipSettingsProfileService } from '../championship/platform-profile-service';
import type { PlatformRatingProfileService } from '../player-ratings/rating-profile-service';
import type { PlatformLockProfileService } from '../events/lock-profile-service';
import type { PlatformScoringProfileService } from '../player-scores/scoring-profile-service';
import type { PlatformPricingProfileService, PlatformTierProfileService } from './profile-service';
import { AccessRole } from '../../plugins/route-access';

const PROFILE_PARAMS = {
  type: 'object',
  required: ['profileId'],
  properties: { profileId: { type: 'string', format: 'uuid' } },
};

type ProfileParams = { Params: { profileId: string } };

const errors = errorResponses;

export interface PlatformTierProfilesModuleOptions {
  platformTierProfiles: PlatformTierProfileService;
}

export function platformTierProfilesModule(fastify: FastifyInstance, opts: PlatformTierProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const tags = ['Tier profiles'];
  const { platformTierProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'List tier profiles',
      description: 'Every tier profile, by name, each with how many sport leagues name it. Root admin only.',
      operationId: 'listPlatformTierProfiles',
      response: { 200: schemaRef('PlatformTierProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformTierProfileListResponse> => ({
      platformTierProfiles: (await platformTierProfiles.list()).map(({ profile, sportLeagueCount }) => toPlatformTierProfileDto(profile, sportLeagueCount)),
    }),
  });

  fastify.post('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'Create a tier profile',
      description: '409 PLATFORM_TIER_PROFILE_CODE_TAKEN or PLATFORM_TIER_PROFILE_NAME_TAKEN when another tier profile has the code or the name; 422 PLATFORM_TIER_PROFILE_INVALID when lastTierMax is not set exactly for a CAPPED last tier. Root admin only.',
      operationId: 'createPlatformTierProfile',
      body: schemaRef('PlatformTierProfileWriteRequest'),
      response: { 201: schemaRef('PlatformTierProfileResponse'), ...errors(400, 401, 403, 409, 422) },
    },
    handler: async (request: FastifyRequest<{ Body: PlatformTierProfileWriteRequest }>, reply: FastifyReply) => {
      const { profile, sportLeagueCount } = await platformTierProfiles.create(request.body);
      return reply.status(201).send({ platformTierProfile: toPlatformTierProfileDto(profile, sportLeagueCount) } satisfies PlatformTierProfileResponse);
    },
  });

  fastify.delete('/:profileId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'Delete a tier profile',
      description: '409 PLATFORM_TIER_PROFILE_IN_USE while any sport league names it: point those leagues at another profile first. 404 PLATFORM_TIER_PROFILE_NOT_FOUND for an unknown profile. Root admin only.',
      operationId: 'deletePlatformTierProfile',
      params: PROFILE_PARAMS,
      response: { 204: { type: 'null' }, ...errors(401, 403, 404, 409) },
    },
    handler: async (request: FastifyRequest<ProfileParams>, reply: FastifyReply) => {
      await platformTierProfiles.delete(request.params.profileId);
      return reply.status(204).send();
    },
  });
}

export interface PlatformPricingProfilesModuleOptions {
  platformPricingProfiles: PlatformPricingProfileService;
}

export function platformPricingProfilesModule(fastify: FastifyInstance, opts: PlatformPricingProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const tags = ['Pricing profiles'];
  const { platformPricingProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'List pricing profiles',
      description: 'Every pricing profile, by name, each with how many sport leagues name it. The price dialog on an event\'s Tiers page offers them. Root admin only.',
      operationId: 'listPlatformPricingProfiles',
      response: { 200: schemaRef('PlatformPricingProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformPricingProfileListResponse> => ({
      platformPricingProfiles: (await platformPricingProfiles.list()).map(({ profile, sportLeagueCount }) => toPlatformPricingProfileDto(profile, sportLeagueCount)),
    }),
  });

  fastify.post('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'Create a pricing profile',
      description: '409 PLATFORM_PRICING_PROFILE_CODE_TAKEN or PLATFORM_PRICING_PROFILE_NAME_TAKEN when another pricing profile has the code or the name; 422 PLATFORM_PRICING_PROFILE_INVALID when the values contradict each other (a floor share above the top share, or a unit larger than the worst price). Root admin only.',
      operationId: 'createPlatformPricingProfile',
      body: schemaRef('PlatformPricingProfileWriteRequest'),
      response: { 201: schemaRef('PlatformPricingProfileResponse'), ...errors(400, 401, 403, 409, 422) },
    },
    handler: async (request: FastifyRequest<{ Body: PlatformPricingProfileWriteRequest }>, reply: FastifyReply) => {
      const { profile, sportLeagueCount } = await platformPricingProfiles.create(request.body);
      return reply.status(201).send({ platformPricingProfile: toPlatformPricingProfileDto(profile, sportLeagueCount) } satisfies PlatformPricingProfileResponse);
    },
  });

  fastify.delete('/:profileId', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags,
      summary: 'Delete a pricing profile',
      description: '409 PLATFORM_PRICING_PROFILE_IN_USE while any sport league names it: point those leagues at another profile first. 404 PLATFORM_PRICING_PROFILE_NOT_FOUND for an unknown profile. Root admin only.',
      operationId: 'deletePlatformPricingProfile',
      params: PROFILE_PARAMS,
      response: { 204: { type: 'null' }, ...errors(401, 403, 404, 409) },
    },
    handler: async (request: FastifyRequest<ProfileParams>, reply: FastifyReply) => {
      await platformPricingProfiles.delete(request.params.profileId);
      return reply.status(204).send();
    },
  });
}

export interface PlatformScoringProfilesModuleOptions {
  platformScoringProfiles: PlatformScoringProfileService;
}

/** Scoring profiles (#2027): read only, since a migration seeds them. */
export function platformScoringProfilesModule(fastify: FastifyInstance, opts: PlatformScoringProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const { platformScoringProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Scoring profiles'],
      summary: 'List scoring profiles',
      description: 'Every scoring profile, by code, each with the stats it weighs and how many sport leagues name it. A migration seeds them; the app does not edit them. Root admin only.',
      operationId: 'listPlatformScoringProfiles',
      response: { 200: schemaRef('PlatformScoringProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformScoringProfileListResponse> => ({
      platformScoringProfiles: (await platformScoringProfiles.list()).map(({ profile, sportLeagueCount }) => toPlatformScoringProfileDto(profile, sportLeagueCount)),
    }),
  });
}

export interface PlatformRatingProfilesModuleOptions {
  platformRatingProfiles: PlatformRatingProfileService;
}

/** Rating profiles (#2028): read only, since a migration seeds them and a profile is never edited (#2364). */
export function platformRatingProfilesModule(fastify: FastifyInstance, opts: PlatformRatingProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const { platformRatingProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Rating profiles'],
      summary: 'List rating profiles',
      description: 'Every rating profile, by code, each with its numbers and how many sport leagues name it. A migration seeds them and nothing edits them. Root admin only.',
      operationId: 'listPlatformRatingProfiles',
      response: { 200: schemaRef('PlatformRatingProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformRatingProfileListResponse> => ({
      platformRatingProfiles: (await platformRatingProfiles.list()).map(({ profile, sportLeagueCount }) => toPlatformRatingProfileDto(profile, sportLeagueCount)),
    }),
  });
}

export interface PlatformLockProfilesModuleOptions {
  platformLockProfiles: PlatformLockProfileService;
}

/** Lock profiles (#3077, #3080): read only, since a migration seeds them and nothing edits one. */
export function platformLockProfilesModule(fastify: FastifyInstance, opts: PlatformLockProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const { platformLockProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Lock profiles'],
      summary: 'List lock profiles',
      description: 'Every lock profile, by code, each with its numbers and how many sport leagues lock by it: the choices for a sport league\'s lock profile. A migration seeds them and nothing edits them. Root admin only.',
      operationId: 'listPlatformLockProfiles',
      response: { 200: schemaRef('PlatformLockProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformLockProfileListResponse> => ({
      platformLockProfiles: (await platformLockProfiles.list()).map(({ profile, sportLeagueCount }) => toPlatformLockProfileDto(profile, sportLeagueCount)),
    }),
  });
}

export interface PlatformChampionshipSettingsProfilesModuleOptions {
  platformChampionshipSettingsProfiles: PlatformChampionshipSettingsProfileService;
}

/** Points profiles (#2483): read only, since a migration seeds them and a profile is never edited (#2364). */
export function platformPointsProfilesModule(fastify: FastifyInstance, opts: PlatformChampionshipSettingsProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const { platformChampionshipSettingsProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Points profiles'],
      summary: 'List points profiles',
      description: 'Every platform points profile, by code, each with its places and the points every place after them earns. A league\'s own custom points are left out. A migration seeds them and nothing edits them; a commissioner picks one in the league\'s championship settings. Root admin only.',
      operationId: 'listPlatformPointsProfiles',
      response: { 200: schemaRef('PlatformPointsProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformPointsProfileListResponse> => ({
      platformPointsProfiles: (await platformChampionshipSettingsProfiles.listPointsProfiles()).map(toPlatformPointsProfileDto),
    }),
  });
}

/** Championship profiles (#2483): read only, since a migration seeds them and a profile is never edited (#2364). */
export function platformChampionshipProfilesModule(fastify: FastifyInstance, opts: PlatformChampionshipSettingsProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const { platformChampionshipSettingsProfiles } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Championship profiles'],
      summary: 'List platform championship profiles',
      description: 'Every championship profile, by code, with which finishes it counts. A migration seeds them and nothing edits them; a commissioner picks one in the league\'s championship settings. Root admin only.',
      operationId: 'listPlatformChampionshipProfiles',
      response: { 200: schemaRef('PlatformChampionshipProfileListResponse'), ...errors(401, 403) },
    },
    handler: async (): Promise<PlatformChampionshipProfileListResponse> => ({
      platformChampionshipProfiles: (await platformChampionshipSettingsProfiles.listChampionshipProfiles()).map(toPlatformChampionshipProfileDto),
    }),
  });
}
