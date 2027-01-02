/**
 * Leagues module — registers all league, invitation, and member management routes.
 */

import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import type { LeagueRepository, SquadMembershipRepository, UserRepository } from '@poolmaster/shared/db';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/leagues.dto';
// Registers ErrorEnvelope and SuccessResponse, which this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import type { LeagueService } from './service';
import type { InvitationService } from './invitation-service';
import type { MemberService } from './member-service';
import type { MemberDirectoryService } from './member-directory-service';
import {
  leagueFromCodeInPath,
  leagueFromPath,
  leagueScope,
  requireWritableLeague,
  existingLeagueFromPath,
  type LeagueScopedModuleOptions,
} from './permissions';
import { createLeagueHandlers } from './handler';
import { createLeagueEventEmailSettingsHandlers } from './event-email-settings-handler';
import type { LeagueEventEmailSettingsService } from './event-email-settings-service';
import type { LeagueSettingsService } from './league-settings-service';
import { createInvitationHandlers } from './invitation-handler';
import { createMemberHandlers } from './member-handler';
import { createLeagueChampionshipSettingsHandler } from './championship-settings-handler';
import type { LeagueChampionshipSettingsService } from './championship-settings-service';
import { createLeagueSetupGuideHandlers } from './setup-guide-handler';
import type { LeagueSetupGuideService } from './setup-guide-service';
import type { LeaguePlanService } from '../plans/league-plan-service';
import type { PlanModuleOptions } from '../plans/routes';
import { AccessRole, RequestLimitProfile } from '../../plugins/route-access';

export interface LeaguesModuleOptions extends PlanModuleOptions, LeagueScopedModuleOptions {
  leagueService: LeagueService;
  invitationService: InvitationService;
  memberService: MemberService;
  memberDirectoryService: MemberDirectoryService;
  leaguePlanService: LeaguePlanService;
  leagueSettingsService: LeagueSettingsService;
  leagueEventEmailSettingsService: LeagueEventEmailSettingsService;
  leagueChampionshipSettingsService: LeagueChampionshipSettingsService;
  leagueSetupGuideService: LeagueSetupGuideService;
  /** The league a route's path names: its access scope and the inactive-league refusal read it. */
  leagues: Pick<LeagueRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUserWithSquadName'>;
  users: Pick<UserRepository, 'findById'>;
}

export function leaguesModule(fastify: FastifyInstance, opts: LeaguesModuleOptions): void {
  // Routes below $ref named components, so they must be registered on this instance.
  void fastify.register(schemaComponentsPlugin);

  const { leagueService, leagueMemberships: membershipRepo, leagues: leagueRepo, users: userRepo } = opts;
  // A write in an inactive league is refused (#2692), after the route's access gate.
  const writableLeague = requireWritableLeague(leagueRepo, leagueFromPath);

  const league = createLeagueHandlers(
    leagueService, opts.squadMemberships, userRepo, opts.planEntitlements, opts.leaguePlanService, systemClock,
  );
  const eventEmailSettings = createLeagueEventEmailSettingsHandlers(opts.leagueSettingsService, opts.leagueEventEmailSettingsService, opts.planEntitlements, systemClock);
  const updateLeagueChampionshipSettings = createLeagueChampionshipSettingsHandler(opts.leagueChampionshipSettingsService, opts.planEntitlements, systemClock);
  const invitation = createInvitationHandlers(opts.invitationService, userRepo, systemClock);
  const setupGuide = createLeagueSetupGuideHandlers(opts.leagueSetupGuideService);
  const member = createMemberHandlers(opts.memberService, opts.memberDirectoryService, userRepo);

  // --- League CRUD ---

  fastify.get('/', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: ['Leagues'],
      summary: 'List leagues',
      description:
        'Returns the leagues the caller belongs to, together with the caller\'s own memberships once as an array. It powers the welcome page, header selector and My Leagues overview. The leagues list is the one inherently multi-league surface, so it is the one place the viewer\'s relationship travels as a set rather than per row (access rule A8). Nothing narrows or pages it. It says nothing about a league\'s members or contests: no member count, and not what is open (#3978).\n\nLoads: each league\'s own row, and the caller\'s own membership of it, because the selector says which leagues the caller runs.\n\nA root admin reads every league through `listCustomerLeagues`. Don\'t use for: one league and the viewer\'s place in it (getLeague), or every league on the platform (listCustomerLeagues).',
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
        'Creates a new private league for the authenticated commissioner using the submitted unique `leagueCode`, then returns the new league together with the creator\'s own membership edges in it.\n\nThe same `LeagueContextResponse` as `getLeague` and `getLeagueByCode`, because creating a league also creates the creator\'s COMMISSIONER membership: the client navigates straight into the league and seeds its context cache from this response rather than issuing a second read (access rule A8). Creating a league also gives the creator their default squad, so `squadMembership` and `squadName` describe it.',
      operationId: 'createLeague',
      body: schemaRef('CreateLeagueRequest'),
      response: {
        201: schemaRef('LeagueContextResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        409: {
          ...schemaRef('ErrorEnvelope'),
          description: 'LEAGUE_CODE_CONFLICT: another league has the code, its `details` a `LeagueCodeRefusalDetails` naming the field `leagueCode`.',
        },
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'LEAGUE_CODE_RESERVED: the code is an email role address (#844), its `details` a `LeagueCodeRefusalDetails` naming the field `leagueCode`.',
        },
      },
    },
    handler: league.createLeague,
  });

  fastify.get('/:id', {
    schema: {
      tags: ['Leagues'],
      summary: 'Get a league and the viewer\'s context in it, by ID',
      description:
        'Returns a league by internal league ID together with the viewer\'s own membership edges in it — their LeagueMembership and their SquadMembership — for authenticated league members, league commissioners, or root admins using platform-level override access.\n\nThe same `LeagueContextResponse` as `getLeagueByCode`: two ways to find one league, one response shape. Use this route when you hold a league ID rather than a league code, as contest-rooted surfaces do (access rule A8). Beside the edges it says what the viewer may do there now (`managesLeague`, `canLeave`, `canActivate`) and why the league takes no changes, if it takes none (`changeRefusal`, #4382).\n\n404 LEAGUE_NOT_FOUND for a league that does not exist; otherwise active members only (root admins bypass): 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE. Don\'t use for: the leagues the caller belongs to (listLeagues), or a league known by its code (getLeagueByCode).',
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
        'The league-context call. Returns a league by its stable league code together with the viewer\'s own membership edges in it — their LeagueMembership and their SquadMembership. This is the preferred route for bookmarkable `/league/<leagueCode>` web navigation, it allows root-admin override access without faking league membership, and it is the one response that carries viewer context: every other league-scoped response omits it because the client already holds this one (access rule A8). Beside the edges it says what the viewer may do there now (`managesLeague`, `canLeave`, `canActivate`) and why the league takes no changes, if it takes none (`changeRefusal`, #4382). Don\'t use for: a league known by its id (getLeague).',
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

  fastify.put('/:id/championship-settings', {
    schema: {
      tags: ['Leagues'],
      summary: 'Update the league\'s championship settings',
      description:
        `Saves everything the Championship settings page holds for an active league, in one write (#4123): whether the league championship and the league's cups show (#2667), the championship's name, points profile and which contests count (#841, #2035), and whether the record book shows its Hall of Lame. Every setting is sent every time, and a refused one changes nothing. A switch set OFF hides its part: its features leave \`planEntitlements.features\` for \`planEntitlements.switchedOff\`, its routes answer 403 LEAGUE_FEATURE_SWITCHED_OFF, and the work behind it keeps running (cups are still crowned, the year still closes), so turning it on again loses nothing. \`pointsSource\` says where the points come from: PROFILE with \`platformPointsProfileId\`, a platform profile, or CUSTOM with \`customPoints\`, the league's own points for 1st, 2nd and so on. Open cups and the open championship year score on read, so they follow the new profiles at once; crowned cups and closed years keep the profiles they froze. The first save also completes the setup guide's CHOOSE_CHAMPIONSHIPS step. Send a setting the league's plan leaves out as it stands: changing it is refused with 403 PLAN_FEATURE_NOT_INCLUDED, its \`details\` a \`PlanFeatureRefusalDetails\` naming the feature (root admins too): CHAMPIONSHIP and CUP_STANDINGS for the switches, CUP_SETTINGS for the name, points and contests counted, RECORD_BOOK for hallOfLameVisible. The name is compared as saved and custom points place by place, so what listChampionshipProfiles answers as \`currentPoints\` can always be sent back. 422 CUP_CUSTOM_POINTS_INVALID when a place earns more than the one above it, its \`details\` a \`CustomPointsRefusalDetails\`; 422 POINTS_PROFILE_NOT_ALLOWED for a profile that is not a platform one, its \`details\` a \`PointsProfileRefusalDetails\`; 422 CHAMPIONSHIP_PROFILE_NOT_FOUND for an unknown championship profile; LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.`,
      operationId: 'updateLeagueChampionshipSettings',
      body: schemaRef('UpdateLeagueChampionshipSettingsRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: updateLeagueChampionshipSettings,
  });

  fastify.put('/:id/plan', {
    schema: {
      tags: ['Leagues'],
      summary: 'Change the league\'s plan',
      description:
        'Moves an active league to another plan (#945): any commissioner of the league, or a root admin, may pick a plan at any time, free, and it applies at once. A plan whose `commissionerSelectable` is false only a root admin may pick. Every change is logged with who made it; picking the plan the league is already on changes and logs nothing. A lower plan only stops new things: nothing the league already has is removed. Returns the league with its new `planEntitlements`. 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league; 422 LEAGUE_PLAN_NOT_AVAILABLE when a commissioner picks a plan not offered yet; 409 LEAGUE_PLAN_CHANGED when someone else changed the plan during this change, which then changes and logs nothing.',
      operationId: 'updateLeaguePlan',
      body: schemaRef('UpdateLeaguePlanRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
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

  fastify.put('/:id/customer-plan', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Leagues'],
      summary: 'Save a league\'s plan and gifted plan end as root admin',
      description:
        'Root admin only: the one save of a league on Customers › Leagues (#3132). Moves the league to `plan` as updateLeaguePlan does (any plan, `commissionerSelectable` or not), then moves its renewal date out to `extendRenewalMonths` from now, logged with who made it; a date already later is kept and not logged, and a league below the gifted plan (`previewPlan` on listLeaguePlans) moves up to it, logged as a GIFT_RESTORED plan change (#2417). Each only when sent, in one transaction: a refused part leaves the league as it was. Returns the league as the save leaves it. 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE when a plan is sent for an inactive league, whose gift can still be extended; 404 LEAGUE_NOT_FOUND; 409 LEAGUE_PLAN_CHANGED when someone else changed the plan during this save; 422 LEAGUE_PLAN_BELOW_PREVIEW when a plan below the gifted plan is sent with an extension, which would move the league off it.',
      operationId: 'updateCustomerLeaguePlan',
      body: schemaRef('UpdateCustomerLeaguePlanRequest'),
      response: {
        200: schemaRef('LeagueResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: {
          ...schemaRef('ErrorEnvelope'),
          description: 'LEAGUE_PLAN_BELOW_PREVIEW: the plan is below the gifted plan and an extension is sent with it (#4617), its `details` a `LeaguePlanRefusalDetails` naming the field `plan`.',
        },
      },
    },
    handler: league.updateCustomerLeaguePlan,
  });

  fastify.get('/:id/settings', {
    schema: {
      tags: ['Leagues'],
      summary: 'Read what the League settings pages show',
      description:
        'What the League settings pages show a commissioner beyond the league itself (#4390): the active commissioners by name, in the order they joined, the sport leagues the favorites are chosen from (`choosableSportLeagues`, every one that is turned on, in the platform\'s sport league order, #4267), which of them are favorites (#2709), which the favorites form starts from, with how many days ahead the "Coming up soon" email goes (#4382). Favorites never restrict anything: they come first in Create contest\'s menu and aim the commissioners\' event emails. Set with updateLeagueEventEmailSettings. `deleteRefusal` says why the league cannot be permanently deleted now, by the rule `deleteLeague` refuses by (#4404). Commissioners only. A field is added here only with the settings screen that shows it. Five statements. Don\'t use for: a fact another page wants about a league (getLeagueByCode), the members (listLeagueMembers), or Create contest\'s menu (getCreateContestMenu).',
      operationId: 'getLeagueSettings',
      response: {
        200: schemaRef('LeagueSettingsResponse'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: eventEmailSettings.getLeagueSettings,
  });

  fastify.put('/:id/event-email-settings', {
    schema: {
      tags: ['Leagues'],
      summary: 'Choose the league\'s favorite sports and how its commissioners hear about upcoming events',
      description:
        'Allows a commissioner to set an active league\'s favorite sport leagues (#2709) and how its commissioners hear about upcoming events (#851): "Coming up soon" ahead of an event (by `comingUpEmailLeadDays`, on getLeagueSettings) and "Ready for contests" once it is released, or a weekly digest. Emails go for favorites only while the league has any; [] (no favorites, the default) hears about every sport league. Favorites never restrict what the league can do. The list is replaced whole, except that a favorite whose sport league is turned off is kept whatever is sent (#4267): it is left out of every read and is a favorite again once the sport league is back on. Turning the weekly digest on needs the event notice emails (`EMAIL_EVENT_NOTICES`) in the league\'s plan: 403 PLAN_FEATURE_NOT_INCLUDED otherwise. One email per event, or a digest the league already has, saves on every plan. 404 SPORT_LEAGUE_NOT_FOUND for an id that is not a sport league; LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'updateLeagueEventEmailSettings',
      body: schemaRef('UpdateLeagueEventEmailSettingsRequest'),
      response: {
        200: schemaRef('LeagueEventEmailSettingsResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath) },
    handler: eventEmailSettings.updateLeagueEventEmailSettings,
  });

  // --- Setup guide (#2705) ---

  fastify.get('/:id/setup-guide', {
    schema: {
      tags: ['Leagues'],
      summary: 'Read a league\'s setup guide',
      description:
        'The steps a commissioner takes after creating a league (#2705), each worked out from the league\'s rows: INVITE_MEMBERS (a member beyond the first joined, an email invitation sent, or a join link made), REVIEW_SETTINGS (a commissioner confirmed the settings) and CREATE_CONTEST (any contest, a Set up draft included). A done step names the fact that made it done (`doneBy`) and never how many (#4106). `isShown` says whether League Home shows it: false once every step is done, once a commissioner dismissed it, or while the league is inactive. Commissioners only.',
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
        409: schemaRef('ErrorEnvelope'),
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
        409: schemaRef('ErrorEnvelope'),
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
        'Creates direct email invitations for the target league and queues each one\'s email; each sent invitation carries its email status. Existing members and pending duplicate invitees are reported separately in the response. An inactive league refuses with 409 `LEAGUE_INACTIVE`. 409 `LEAGUE_INVITATION_DAILY_LIMIT_REACHED` (details: InvitationDailyLimitDetails) when it would take the league past the invitation emails it may send in a US Eastern day, league and co-owner invitations together; nothing is sent then.',
      operationId: 'sendLeagueInvitations',
      body: schemaRef('SendLeagueInvitationsRequest'),
      response: {
        201: schemaRef('SendLeagueInvitationsResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.COMMISSIONER], scope: leagueScope(membershipRepo, leagueFromPath), limit: RequestLimitProfile.MAIL_TRIGGER },
    handler: invitation.sendInvitations,
  });

  fastify.get('/:id/invitations', {
    schema: {
      tags: ['Leagues'],
      summary: 'List a league\'s outstanding invitations',
      description:
        'Lists the league\'s outstanding invitations, newest first: every email invite and join link not yet accepted or cancelled, each with its status worked out by the API (EXPIRED once past its expiresAt), and each email invite with where its latest email stands. Accepted and cancelled invitations are not listed. `sendRefusal` says beforehand why no more invitation emails can be sent today. Commissioner only.',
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
        'Renews an outstanding email invitation: a new invite code (the old link stops working), a new expiry, and the invitation email queued again. 409 LEAGUE_INVITATION_NOT_RESENDABLE for a join link or an accepted or cancelled invitation, and 409 LEAGUE_INACTIVE while the league is inactive. 409 `LEAGUE_INVITATION_DAILY_LIMIT_REACHED` (details: InvitationDailyLimitDetails) when it would take the league past the invitation emails it may send in a US Eastern day, league and co-owner invitations together; the old link then keeps working. Commissioner only.',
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
        'Creates a reusable invitation link for the target league. The resulting invite code is later previewed through the public invitation endpoints. An inactive league refuses with 409 `LEAGUE_INACTIVE`.',
      operationId: 'generateInviteLink',
      body: schemaRef('GenerateInviteLinkRequest'),
      response: {
        201: schemaRef('GenerateInviteLinkResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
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
        'Allows a commissioner to promote or demote a member within the league. 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league.',
      operationId: 'changeMemberRole',
      body: schemaRef('ChangeLeagueMemberRoleRequest'),
      response: {
        200: schemaRef('LeagueMembershipResponse'),
        400: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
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
        'Allows the authenticated user to leave a league through their own membership rather than through a commissioner-managed removal flow. Active members only: 403 LEAGUE_MEMBERSHIP_REQUIRED or LEAGUE_MEMBERSHIP_INACTIVE for anyone else. 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE for an inactive league: leaving ends the member\'s team there, which an inactive league keeps as it is.',
      operationId: 'leaveLeague',
      response: {
        200: schemaRef('SuccessResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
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
