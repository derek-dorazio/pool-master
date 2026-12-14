/**
 * Leagues module — registers all league, invitation, and member management routes.
 */

import { leagueMembershipCache } from '../../core/wiring';
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import { PlanFeature } from '@poolmaster/shared/domain';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/leagues.dto';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import {
  PrismaContestRepository,
  PrismaChampionshipProfileRepository,
  PrismaLeagueRepository,
  PrismaPointsProfileRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueInvitationRepository,
  PrismaSquadMembershipRepository,
  PrismaInvitationEmailTransaction,
  PrismaMembershipTransaction,
  PrismaSportLeagueRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
  PrismaLeagueCupSettingsTransaction,
  PrismaLeagueJoinTransaction,
  PrismaLeagueFeatureSwitchRepository,
  PrismaLeagueSetupGuideRepository,
  PrismaLeagueFavoriteSportLeagueRepository,
} from '../../adapters';
import { LeagueService } from './service';
import { InvitationService } from './invitation-service';
import { MemberService } from './member-service';
import { MemberDirectoryService } from './member-directory-service';
import {
  leagueFromCodeInPath,
  leagueFromPath,
  leagueScope,
  requireWritableLeague,
  existingLeagueFromPath,
} from './permissions';
import { createLeagueHandlers } from './handler';
import { createLeagueEventEmailSettingsHandlers } from './event-email-settings-handler';
import { LeagueEventEmailSettingsService } from './event-email-settings-service';
import { createInvitationHandlers } from './invitation-handler';
import { createMemberHandlers } from './member-handler';
import { createLeagueFeatureSwitchHandler } from './feature-switch-handler';
import { LeagueFeatureSwitchService } from './feature-switch-service';
import { createLeagueSetupGuideHandlers } from './setup-guide-handler';
import { LeagueSetupGuideService } from './setup-guide-service';
import { getAppPrisma } from '../../core/prisma-context';
import { readApplicationBaseUrl, type MailModuleOptions } from '../email';
import { LeaguePlanService } from '../plans/league-plan-service';
import type { PlanModuleOptions } from '../plans/routes';
import { describePlanFeatureGate, requirePlanFeatures } from '../plans/plan-feature-gate';
import type { MemberJoinedModuleOptions } from '../notifications/member-joined-notices';
import { AccessRole } from '../../plugins/route-access';

export function leaguesModule(fastify: FastifyInstance, opts: MailModuleOptions & PlanModuleOptions & MemberJoinedModuleOptions): void {
  // Routes below $ref named components, so they must be registered on this instance.
  void fastify.register(schemaComponentsPlugin);

  const prisma = getAppPrisma(fastify);
  const leagueRepo = new PrismaLeagueRepository(prisma);
  // A write in an inactive league is refused (#2692), after the route's access gate.
  const writableLeague = requireWritableLeague(leagueRepo, leagueFromPath);
  const membershipRepo = new PrismaLeagueMembershipRepository(prisma, leagueMembershipCache);
  const invitationRepo = new PrismaLeagueInvitationRepository(prisma);
  const squadRepo = new PrismaSquadRepository(prisma);
  const squadMembershipRepo = new PrismaSquadMembershipRepository(prisma);
  const userRepo = new PrismaUserRepository(prisma);
  const joins = new PrismaLeagueJoinTransaction(prisma, leagueMembershipCache);
  const email = opts.email;
  const appBaseUrl = readApplicationBaseUrl(process.env);

  const leagueService = new LeagueService({ now: systemClock, membershipCache: leagueMembershipCache,
    leagues: leagueRepo,
    memberships: membershipRepo,
    joins,
    users: userRepo,
    pointsProfiles: new PrismaPointsProfileRepository(prisma),
    championshipProfiles: new PrismaChampionshipProfileRepository(prisma),
    cupSettings: new PrismaLeagueCupSettingsTransaction(prisma),
    prisma,
    logger: fastify.log,
  });
  const invitationService = new InvitationService({ now: systemClock,
    invitations: invitationRepo,
    memberships: membershipRepo,
    leagues: leagueRepo,
    joins,
    users: userRepo,
    contests: new PrismaContestRepository(prisma),
    memberJoined: opts.memberJoined,
    squadMemberships: squadMembershipRepo,
    logger: fastify.log,
    email,
    invitationEmails: new PrismaInvitationEmailTransaction(prisma),
    appBaseUrl,
  });
  const memberService = new MemberService({
    leagueMemberships: membershipRepo,
    membershipTransaction: new PrismaMembershipTransaction(prisma, leagueMembershipCache),
    logger: fastify.log,
  });
  const memberDirectoryService = new MemberDirectoryService(membershipRepo, userRepo);

  const leaguePlanService = new LeaguePlanService({ now: systemClock, leagues: leagueRepo, planEntitlements: opts.planEntitlements, logger: fastify.log });
  const league = createLeagueHandlers(
    leagueService, squadRepo, squadMembershipRepo, userRepo, opts.planEntitlements, leaguePlanService, systemClock,
  );
  const eventEmailSettings = createLeagueEventEmailSettingsHandlers(new LeagueEventEmailSettingsService({
    leagues: leagueRepo,
    favorites: new PrismaLeagueFavoriteSportLeagueRepository(prisma),
    sportLeagues: new PrismaSportLeagueRepository(prisma),
    logger: fastify.log,
  }), opts.planEntitlements, leagueService, systemClock);
  const updateLeagueFeatureSwitches = createLeagueFeatureSwitchHandler(new LeagueFeatureSwitchService({ now: systemClock,
    leagues: leagueRepo,
    switches: new PrismaLeagueFeatureSwitchRepository(prisma),
    logger: fastify.log,
  }), opts.planEntitlements, leagueService, systemClock);
  const invitation = createInvitationHandlers(invitationService, userRepo, systemClock);
  const setupGuide = createLeagueSetupGuideHandlers(new LeagueSetupGuideService({ now: systemClock,
    guides: new PrismaLeagueSetupGuideRepository(prisma),
    logger: fastify.log,
  }));
  const member = createMemberHandlers(memberService, memberDirectoryService, userRepo);

  // --- League CRUD ---

  fastify.get('/', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: ['Leagues'],
      summary: 'List leagues',
      description:
        'Returns the leagues the caller belongs to, together with the caller\'s own memberships once as an array. It powers the welcome page, header selector and My Leagues overview. The leagues list is the one inherently multi-league surface, so it is the one place the viewer\'s relationship travels as a set rather than per row (access rule A8). Nothing narrows or pages it.\n\nA root admin reads every league through `listCustomerLeagues`.',
      operationId: 'listLeagues',
      response: {
        200: schemaRef('LeagueListResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
      },
    },
    handler: league.listLeagues,
  });

  fastify.post('/', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: ['Leagues'],
      summary: 'Create a new league',
      description:
        'Creates a new private league for the authenticated commissioner using the submitted unique `leagueCode`, then returns the new league together with the creator\'s own membership edges in it.\n\nThe same `LeagueContextResponse` as `getLeague` and `getLeagueByCode`, because creating a league also creates the creator\'s COMMISSIONER membership: the client navigates straight into the league and seeds its context cache from this response rather than issuing a second read (access rule A8). Creating a league also gives the creator their default squad, so `squadMembership`, `squadName` and `activeTeamCount` describe it.',
      operationId: 'createLeague',
      body: schemaRef('CreateLeagueRequest'),
      response: {
        201: schemaRef('LeagueContextResponse'),
        401: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: league.createLeague,
  });

  fastify.get('/:id', {
    schema: {
      tags: ['Leagues'],
      summary: 'Get a league and the viewer\'s context in it, by ID',
      description:
        'Returns a league by internal league ID together with the viewer\'s own membership edges in it — their LeagueMembership and their SquadMembership — for authenticated league members, league commissioners, or root admins using platform-level override access.\n\nThe same `LeagueContextResponse` as `getLeagueByCode`: two ways to find one league, one response shape. Use this route when you hold a league ID rather than a league code, as contest-rooted surfaces do (access rule A8).\n\n404 LEAGUE_NOT_FOUND for a league that does not exist; otherwise active members only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE.',
      operationId: 'getLeague',
      response: {
        200: schemaRef('LeagueContextResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, existingLeagueFromPath(leagueRepo)) },
    handler: league.getLeague,
  });

  fastify.get('/code/:leagueCode', {
    schema: {
      tags: ['Leagues'],
      summary: 'Get league details by league code',
      description:
        'The league-context call. Returns a league by its stable league code together with the viewer\'s own membership edges in it — their LeagueMembership and their SquadMembership. This is the preferred route for bookmarkable `/league/<leagueCode>` web navigation, it allows root-admin override access without faking league membership, and it is the one response that carries viewer context: every other league-scoped response omits it because the client already holds this one (access rule A8).',
      operationId: 'getLeagueByCode',
      response: {
        200: schemaRef('LeagueContextResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromCodeInPath((leagueCode) => leagueService.findByCode(leagueCode))) },
    handler: league.getLeagueByCode,
  });

  fastify.put('/:id/details', {
    schema: {
      tags: ['Leagues'],
      summary: 'Update league details',
      description:
        'Allows a commissioner to edit an active league\'s name, description and built-in icon in one request, so the change applies whole or not at all. League code remains immutable after creation.',
      operationId: 'updateLeagueDetails',
      body: schemaRef('UpdateLeagueDetailsRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: league.updateLeagueDetails,
  });

  fastify.put('/:id/cup-settings', {
    schema: {
      tags: ['Leagues'],
      summary: 'Update the league\'s championship settings',
      description:
        `Allows a commissioner to set an active league's championship name, points profile and championship profile (#841, #2035) in one request. Send platformPointsProfileId to pick a platform profile or the league's own, or customPoints (1st place first) for the league's own custom points, never both. Open cups and the open championship year score on read, so they follow the new profiles at once; crowned cups and closed years keep the profiles they froze. 400 CUP_CUSTOM_POINTS_INVALID when neither or both are sent, or the custom points are out of range or rise; 422 POINTS_PROFILE_NOT_ALLOWED for a profile the league cannot pick; 422 CHAMPIONSHIP_PROFILE_NOT_FOUND for an unknown championship profile; LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league. ${describePlanFeatureGate([PlanFeature.CUP_SETTINGS])} Changing hallOfLameVisible also needs RECORD_BOOK, the same 403 otherwise.`,
      operationId: 'updateLeagueCupSettings',
      body: schemaRef('UpdateLeagueCupSettingsRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    preHandler: requirePlanFeatures(opts.planEntitlements, [PlanFeature.CUP_SETTINGS]),
    handler: league.updateLeagueCupSettings,
  });

  fastify.put('/:id/plan', {
    schema: {
      tags: ['Leagues'],
      summary: 'Change the league\'s plan',
      description:
        'Moves an active league to another plan (#945): any commissioner of the league, or a root admin, may pick a plan at any time, free, and it applies at once. A plan whose `commissionerSelectable` is false only a root admin may pick. Every change is logged with who made it; picking the plan the league is already on changes and logs nothing. A lower plan only stops new things: nothing the league already has is removed. Returns the league with its new `planEntitlements`. 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league; 400 LEAGUE_PLAN_NOT_AVAILABLE when a commissioner picks a plan not offered yet; 409 LEAGUE_PLAN_CHANGED when someone else changed the plan during this change, which then changes and logs nothing.',
      operationId: 'updateLeaguePlan',
      body: schemaRef('UpdateLeaguePlanRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: league.updateLeaguePlan,
  });

  fastify.post('/plan-renewals/extend', {
    schema: {
      tags: ['Leagues'],
      summary: 'Extend every running gifted plan',
      description:
        'Root admin only (#986). Moves the renewal date of every league whose gifted plan still runs out to `months` from now; a league whose date is already later keeps it. Each move is logged with who made it, from which date and to which. Returns how many leagues moved and the date they moved to.',
      operationId: 'extendRunningPlanRenewals',
      body: schemaRef('ExtendPlanRenewalRequest'),
      response: {
        200: schemaRef('ExtendRunningPlanRenewalsResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.ROOT_ADMIN] },
    handler: league.extendRunningPlanRenewals,
  });

  fastify.post('/:id/plan-renewal/extend', {
    schema: {
      tags: ['Leagues'],
      summary: 'Extend the league\'s gifted plan',
      description:
        'Root admin only (#986). Moves the league\'s renewal date out to `months` from now, logged with who made it, from which date and to which; a date already later is kept and nothing is logged. A league below the gifted plan (`previewPlan` on listLeaguePlans) moves up to it, logged as a GIFT_RESTORED plan change (#2417); one at or above it keeps its plan. Returns the league with its new `planRenewsAt` and `giftEndsAt`. 404 LEAGUE_NOT_FOUND for a missing league.',
      operationId: 'extendLeaguePlanRenewal',
      body: schemaRef('ExtendPlanRenewalRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.ROOT_ADMIN] },
    handler: league.extendLeaguePlanRenewal,
  });

  fastify.put('/:id/customer-plan', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Leagues'],
      summary: 'Save a league\'s plan and gifted plan end as root admin',
      description:
        'Root admin only: the one save of a league on Customers › Leagues (#3132). Moves the league to `plan` as updateLeaguePlan does (any plan, `commissionerSelectable` or not), then extends its gifted plan to `extendRenewalMonths` from now as extendLeaguePlanRenewal does, each only when sent, in one transaction: a refused part leaves the league as it was. Returns the league as the save leaves it. 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE when a plan is sent for an inactive league; 404 LEAGUE_NOT_FOUND; 409 LEAGUE_PLAN_CHANGED when someone else changed the plan during this save.',
      operationId: 'updateCustomerLeaguePlan',
      body: schemaRef('UpdateCustomerLeaguePlanRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    handler: league.updateCustomerLeaguePlan,
  });

  fastify.get('/:id/favorite-sport-leagues', {
    schema: {
      tags: ['Leagues'],
      summary: 'Read a league\'s favorite sports',
      description:
        'The league\'s favorite sport leagues (#2709), in the platform\'s sport league order, and the sport of the first, which Create contest opens on. Favorites never restrict anything: they come first and aim the commissioners\' event emails. Set with updateLeagueEventEmailSettings. Commissioners only.',
      operationId: 'getLeagueFavoriteSportLeagues',
      response: {
        200: schemaRef('LeagueFavoriteSportLeaguesResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: eventEmailSettings.getLeagueFavoriteSportLeagues,
  });

  fastify.put('/:id/event-email-settings', {
    schema: {
      tags: ['Leagues'],
      summary: 'Choose the league\'s favorite sports and how its commissioners hear about upcoming events',
      description:
        'Allows a commissioner to set an active league\'s favorite sport leagues (#2709) and how its commissioners hear about upcoming events (#851): "Coming up soon" about 10 days before an event and "Ready for contests" once it is released, or a weekly digest. Emails go for favorites only while the league has any; [] (no favorites, the default) hears about every sport league. Favorites never restrict what the league can do. The list is replaced whole. 400 SPORT_LEAGUE_NOT_FOUND for an id that is not a sport league; LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'updateLeagueEventEmailSettings',
      body: schemaRef('UpdateLeagueEventEmailSettingsRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: eventEmailSettings.updateLeagueEventEmailSettings,
  });

  fastify.put('/:id/feature-switches', {
    schema: {
      tags: ['Leagues'],
      summary: 'Turn the league championship and the league\'s cups on or off',
      description:
        'Allows a commissioner to turn an active league\'s championship and its cups and trophy shelf on or off (#2667), both sent every time; both start ON. OFF hides the part: its features leave `planEntitlements.features` and are listed in `planEntitlements.switchedOff`, and its routes answer 403 LEAGUE_FEATURE_SWITCHED_OFF. The work behind it keeps running (cups are still crowned, the year still closes), so turning it on again loses nothing. The first save also completes the setup guide\'s CHOOSE_CHAMPIONSHIPS step. Any plan may save the switches; a part the plan leaves out stays out. LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'updateLeagueFeatureSwitches',
      body: schemaRef('UpdateLeagueFeatureSwitchesRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: updateLeagueFeatureSwitches,
  });

  // --- Setup guide (#2705) ---

  fastify.get('/:id/setup-guide', {
    schema: {
      tags: ['Leagues'],
      summary: 'Read a league\'s setup guide',
      description:
        'The steps a commissioner takes after creating a league (#2705), each worked out from the league\'s rows: INVITE_MEMBERS (a member beyond the first joined, an email invitation sent, or a join link made), REVIEW_SETTINGS (a commissioner confirmed the settings) and CREATE_CONTEST (any contest, a Set up draft included). `isShown` says whether League Home shows it: false once every step is done, once a commissioner dismissed it, or while the league is inactive. Commissioners only.',
      operationId: 'getLeagueSetupGuide',
      response: {
        200: schemaRef('LeagueSetupGuideResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: setupGuide.getLeagueSetupGuide,
  });

  fastify.post('/:id/setup-guide/settings-confirmed', {
    schema: {
      tags: ['Leagues'],
      summary: 'Confirm a league\'s settings in its setup guide',
      description:
        'Marks the setup guide\'s REVIEW_SETTINGS step done (#2705). Written once: confirming again keeps the first time. Answers the guide. LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league. Commissioners only.',
      operationId: 'confirmLeagueSetupSettings',
      response: {
        200: schemaRef('LeagueSetupGuideResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: setupGuide.confirmLeagueSetupSettings,
  });

  fastify.post('/:id/setup-guide/dismiss', {
    schema: {
      tags: ['Leagues'],
      summary: 'Dismiss a league\'s setup guide',
      description:
        'Hides the setup guide for every commissioner of the league (#2705). Written once, and nothing reopens it. Answers the guide, with `isShown` false. LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league. Commissioners only.',
      operationId: 'dismissLeagueSetupGuide',
      response: {
        200: schemaRef('LeagueSetupGuideResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: setupGuide.dismissLeagueSetupGuide,
  });

  fastify.post('/:id/inactivate', {
    schema: {
      tags: ['Leagues'],
      summary: 'Inactivate a league',
      description:
        'Marks a league inactive. Inactive leagues remain visible, but this action is the required first step before a permanent delete becomes available.\n\nOne operation for both callers: a commissioner of the league, or a root admin exercising platform authority. This replaced `inactivateLeague` + `adminInactivateLeague`.',
      operationId: 'inactivateLeague',
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: league.inactivateLeague,
  });

  fastify.post('/:id/activate', {
    schema: {
      tags: ['Leagues'],
      summary: 'Activate a league',
      description:
        'Allows a commissioner to reactivate an inactive league so normal league usage and commissioner edits become available again.',
      operationId: 'activateLeague',
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: league.activateLeague,
  });

  fastify.delete('/:id', {
    schema: {
      tags: ['Leagues'],
      summary: 'Delete an inactive league permanently',
      description:
        'Permanently deletes an inactive league after the caller types the exact `leagueCode` confirmation. This removes league-owned data and relationships while preserving user accounts.\n\nOne operation for both callers: a commissioner of the league, or a root admin exercising platform authority. This replaced `deleteLeague` + `adminDeleteLeague`.',
      operationId: 'deleteLeague',
      body: schemaRef('DeleteLeagueRequest'),
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: league.deleteLeague,
  });

  // --- Invitations ---

  fastify.post('/:id/invitations', {
    schema: {
      tags: ['Leagues'],
      summary: 'Send email invitations to join a league',
      description:
        'Creates direct email invitations for the target league and queues each one\'s email; each sent invitation carries its email status. Existing members and pending duplicate invitees are reported separately in the response. An inactive league refuses with 400 `LEAGUE_INACTIVE`.',
      operationId: 'sendLeagueInvitations',
      body: schemaRef('SendLeagueInvitationsRequest'),
      response: {
        201: schemaRef('SendLeagueInvitationsResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: invitation.sendInvitations,
  });

  fastify.get('/:id/invitations', {
    schema: {
      tags: ['Leagues'],
      summary: 'List a league\'s outstanding invitations',
      description:
        'Lists the league\'s outstanding invitations, newest first: every email invite and join link not yet accepted or cancelled, each with its status worked out by the API (EXPIRED once past its expiresAt), and each email invite with where its latest email stands. Accepted and cancelled invitations are not listed. Commissioner only.',
      operationId: 'listLeagueInvitations',
      response: {
        200: schemaRef('ListLeagueInvitationsResponse'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: invitation.listInvitations,
  });

  fastify.post('/:id/invitations/:invitationId/resend', {
    schema: {
      tags: ['Leagues'],
      summary: 'Resend an email invitation',
      description:
        'Renews an outstanding email invitation: a new invite code (the old link stops working), a new expiry, and the invitation email queued again. 409 LEAGUE_INVITATION_NOT_RESENDABLE for a join link or an accepted or cancelled invitation, and 409 LEAGUE_INACTIVE while the league is inactive. Commissioner only.',
      operationId: 'resendLeagueInvitation',
      response: {
        200: schemaRef('ResendLeagueInvitationResponse'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: invitation.resendInvitation,
  });

  fastify.post('/:id/invite-link', {
    schema: {
      tags: ['Leagues'],
      summary: 'Generate a shareable invite link',
      description:
        'Creates a reusable invitation link for the target league. The resulting invite code is later previewed through the public invitation endpoints. An inactive league refuses with 400 `LEAGUE_INACTIVE`.',
      operationId: 'generateInviteLink',
      body: schemaRef('GenerateInviteLinkRequest'),
      response: {
        201: schemaRef('GenerateInviteLinkResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: invitation.generateInviteLink,
  });

  fastify.delete('/:id/invite-link/:code', {
    schema: {
      tags: ['Leagues'],
      summary: 'Cancel an invitation',
      description:
        'Cancels an outstanding invitation by its invite code, a shareable join link or an email invite, so the code can no longer be accepted. The invitation becomes REVOKED. An invitation already accepted or cancelled is refused with 409 LEAGUE_INVITATION_NOT_CANCELLABLE.',
      operationId: 'revokeInviteLink',
      response: {
        200: schemaRef('SuccessResponse'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: invitation.revokeInviteLink,
  });

  // --- Member Management ---

  fastify.get('/:id/members', {
    schema: {
      tags: ['Leagues'],
      summary: 'List league members',
      description:
        'Returns the current league membership list for authenticated members and commissioners. This powers member rosters and commissioner management surfaces.',
      operationId: 'listLeagueMembers',
      response: {
        200: schemaRef('LeagueMembersResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: member.listMembers,
  });

  fastify.put('/:id/members/:userId/role', {
    schema: {
      tags: ['Leagues'],
      summary: 'Change a member role and permissions',
      description:
        'Allows a commissioner to promote or demote a member within the league. 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'changeMemberRole',
      body: schemaRef('ChangeLeagueMemberRoleRequest'),
      response: {
        200: schemaRef('LeagueMembershipResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    preHandler: writableLeague,
    handler: member.changeRole,
  });

  fastify.delete('/:id/members/me', {
    schema: {
      tags: ['Leagues'],
      summary: 'Leave a league as the current member',
      description:
        'Allows the authenticated user to leave a league through their own membership rather than through a commissioner-managed removal flow. Active members only: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE for anyone else. 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league: leaving ends the member\'s team there, which an inactive league keeps as it is.',
      operationId: 'leaveLeague',
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.LEAGUE_MEMBER], scope: leagueScope(membershipRepo, leagueFromPath) },
    preHandler: writableLeague,
    handler: member.leaveLeague,
  });

  /*
   * #202 — `resolveActionItem`, `getLeagueAuditLog` and `getMemberAuditLog` are GONE.
   *
   * All three were read/write APIs in front of features that were never built:
   *
   * - Nothing in the codebase ever created a `CommissionerActionItem`, so the resolve route
   *   could never have anything to resolve.
   * - Nothing ever wrote to the commissioner audit table — its one writer had zero callers —
   *   so both audit reads always returned an empty array. `getLeagueAuditLog` also took
   *   `limit`/`offset`, which §16 forbids.
   *
   * #255 then deleted the audit feature outright — both tables, every writer and every read —
   * and #205 dropped the action-item table and the dashboard's always-empty `actionItems`.
   *
   * #221 removed the commissioner dashboard (`getLeagueDashboard`) itself. It had no frontend
   * caller; its pending invites and join dates now live on Teams and Owners, and contest start
   * and end times on the contest pages.
   */

  /*
   * #202 — the copy-season operation is gone. It copied prior contest definitions into a league to bootstrap
   * a new season, had no frontend caller, and the repo owner removed it from scope.
   */
}
