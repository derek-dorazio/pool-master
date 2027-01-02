/**
 * League DTOs — request/response schemas for league endpoints.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { FAVORITE_SPORT_LEAGUES_MAX, INVITATION_EMAILS_PER_LEAGUE_DAY_MAX, INVITE_EMAILS_PER_SEND_MAX, NAME_MAX_LENGTH, CUSTOM_POINTS_MAX, CUSTOM_POINTS_MAX_PLACES, INVITE_LINK_EXPIRY_DAYS_MAX, NOTE_MAX_LENGTH } from '@poolmaster/shared/domain';
import {
  EmailMessageStatus,
  EmailSkipReason,
  EventEmailDelivery,
  InvitationState,
  InviteType,
  InvitationSendRefusal,
  LeagueChangeRefusal,
  LeagueDeleteRefusal,
  LeagueFeatureSwitch,
  LeagueIconKey,
  LeagueMembershipStatus,
  LeagueRole,
  LeagueSetupStep,
  LeagueSetupStepDoneBy,
  LeagueStatus,
} from '@poolmaster/contract';
import { DateTimeSchema, EmailInputSchema } from './common.dto';
import { SquadMembershipDtoSchema, UpdateSquadRequestSchema } from './squads.dto';
import { MemberUserDtoSchema } from './users.dto';
import { PointsProfilePlaceDtoSchema } from './championship.dto';
import { PlanEntitlementsDtoSchema } from './plans.dto';

/** A league's status (#3024), as every league answer carries it. */
export const LeagueStatusSchema = z.enum(LeagueStatus).describe(
  'The league\'s status: INACTIVE once a commissioner or a root admin inactivates it, the step before a permanent delete; '
  + 'an inactive league is read-only outside its lifecycle actions. ACTIVE again when one activates it.',
);

/** The curated league icon catalog, shared by the league response and the details update. */
const LeagueIconKeySchema = z.enum([
  LeagueIconKey.GOLF_FLAG,
  LeagueIconKey.GOLF_BALL,
  LeagueIconKey.FOOTBALL,
  LeagueIconKey.FOOTBALL_HELMET,
  LeagueIconKey.BASKETBALL,
  LeagueIconKey.BASKETBALL_HOOP,
  LeagueIconKey.CHECKERED_FLAG,
  LeagueIconKey.RACING_WHEEL,
  LeagueIconKey.TENNIS_BALL,
  LeagueIconKey.TENNIS_RACKET,
  LeagueIconKey.HORSESHOE,
  LeagueIconKey.SOCCER_BALL,
  LeagueIconKey.HOCKEY_STICK,
  LeagueIconKey.HOCKEY_PUCK,
  LeagueIconKey.BASEBALL,
  LeagueIconKey.BASEBALL_BAT,
  LeagueIconKey.FIGHT_GLOVE,
  LeagueIconKey.TROPHY,
  LeagueIconKey.WHISTLE,
  LeagueIconKey.STOPWATCH,
]);

// --- Requests ---

const CreateLeagueRequestSchema = z.object({
  name: z.string().min(1).max(NAME_MAX_LENGTH).describe('Primary league name shown in selectors, invites, and league home.'),
  leagueCode: z
    .string()
    .regex(/^[A-Z0-9]{3,16}$/)
    .describe('Required unique league route code used in bookmarkable URLs such as `/league/<leagueCode>`.'),
  description: z.string().max(NOTE_MAX_LENGTH).optional().describe('Optional short description or commissioner-facing summary for the league.'),
}).describe('Commissioner request payload for creating a new private league.');
export type CreateLeagueRequest = z.infer<typeof CreateLeagueRequestSchema>;

export const DeleteLeagueRequestSchema = z.object({
  leagueCode: z
    .string()
    .regex(/^[A-Z0-9]{3,16}$/)
    .describe('Exact league code confirmation required before permanently deleting an inactive league.'),
}).describe('Commissioner confirmation payload for permanently deleting an inactive league.');
export type DeleteLeagueRequest = z.infer<typeof DeleteLeagueRequestSchema>;

const UpdateLeagueDetailsRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe('Updated primary league name shown in selectors, tiles, and league home.'),
  description: z
    .string()
    .trim()
    .max(NOTE_MAX_LENGTH)
    .optional()
    .describe('Optional updated commissioner-facing league description. Omit or send an empty value to clear it.'),
  iconKey: LeagueIconKeySchema
    .describe('Built-in league icon from the curated PoolMaster icon catalog. Send the current icon to keep it.'),
}).describe('Commissioner request payload for editing league details while the league remains active. Name, description and icon are replaced together, so a save either applies all three or none.');
export type UpdateLeagueDetailsRequest = z.infer<typeof UpdateLeagueDetailsRequestSchema>;

const UpdateLeagueChampionshipSettingsRequestSchema = z.object({
  championshipSwitch: z.enum(LeagueFeatureSwitch).describe('ON to show the league championship, OFF to hide it. Its year still closes while OFF.'),
  cupsSwitch: z.enum(LeagueFeatureSwitch).describe('ON to show the league\'s cups and trophy shelf, OFF to hide them. Cups are still crowned while OFF.'),
  cupName: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe('The league championship\'s name, shown after its year.'),
  platformPointsProfileId: z.uuid().nullable().describe('The points profile to pick: a platform one, or the league\'s own custom points, from the championship profiles list. Null when sending `customPoints`. Another league\'s profile or an unknown id is 422 POINTS_PROFILE_NOT_ALLOWED.'),
  customPoints: z
    .array(PointsProfilePlaceDtoSchema)
    .max(CUSTOM_POINTS_MAX_PLACES)
    .nullable()
    .describe(`The league's own points for 1st, 2nd ... (places 1, 2, 3 with no gap, each 0 to ${String(CUSTOM_POINTS_MAX)}, never more than the place above, at most ${String(CUSTOM_POINTS_MAX_PLACES)} places), which become a new profile of the league's: a profile is never edited. Null when picking \`platformPointsProfileId\`. Both or neither, or a list breaking these, is 422 CUP_CUSTOM_POINTS_INVALID.`),
  platformChampionshipProfileId: z.uuid().describe('Which finishes the championship counts: a championship profile from the list. An unknown id is 422 CHAMPIONSHIP_PROFILE_NOT_FOUND.'),
  hallOfLameVisible: z.boolean().describe('Whether the record book shows its Hall of Lame rows, for the whole league.'),
}).describe('Commissioner request payload for the league\'s championship settings: whether the championship and the cups show, the championship\'s name, points profile, which finishes count and whether the Hall of Lame shows, replaced together. A setting the league\'s plan leaves out is sent as it stands. A new points or championship profile rescores the open championship year and every cup not yet crowned; a closed year and a crowned cup keep the profiles they were frozen on.');
export type UpdateLeagueChampionshipSettingsRequest = z.infer<typeof UpdateLeagueChampionshipSettingsRequestSchema>;

const UpdateLeagueEventEmailSettingsRequestSchema = z.object({
  favoriteSportLeagueIds: z
    .array(z.uuid())
    .max(FAVORITE_SPORT_LEAGUES_MAX)
    .describe('The league\'s favorite sport leagues (#2709), replaced whole: its commissioners are emailed about favorites only, and [] (no favorites) hears about every sport league. Favorites never restrict what the league can do. A repeated id counts once. 404 SPORT_LEAGUE_NOT_FOUND for an id that is not a sport league.'),
  eventEmailDelivery: z.enum(EventEmailDelivery).describe('PER_EVENT for a "Coming up soon" and a "Ready for contests" email about each event; WEEKLY_DIGEST for one Monday email listing the next two weeks\' events instead.'),
}).describe('Commissioner request payload for the league\'s favorite sports and how its commissioners hear about upcoming events (#851, #2709): which sport leagues, and one email per event or a weekly digest, replaced together.');
export type UpdateLeagueEventEmailSettingsRequest = z.infer<typeof UpdateLeagueEventEmailSettingsRequestSchema>;

export const LeagueSettingsResponseSchema = z.object({
  commissioners: z.array(MemberUserDtoSchema).describe('The league\'s active commissioners, each by id and name, in the order they joined, first first; a client shows them in this order (#4390).'),
  favoriteSportLeagueIds: z.array(z.uuid()).describe('The league\'s favorite sport leagues (#2709), in the platform\'s sport league order (its sport\'s place, then name). Empty: no favorites, and the commissioners hear about every sport league.'),
  comingUpEmailLeadDays: z.number().int().min(1).describe('How many days before an event starts its "Coming up soon" email goes to the commissioners (#4382), the same for every league: the number the Favorite sports page says. Whether the league gets that email is its plan\'s EMAIL_EVENT_COMING_UP feature.'),
  deleteRefusal: z.enum(LeagueDeleteRefusal).nullable().describe('Why the league cannot be permanently deleted now, by the rule `deleteLeague` refuses by (409 LEAGUE_DELETE_REQUIRES_INACTIVE); null when it can. LEAGUE_ACTIVE: it is inactivated first. A client shows Delete league held with this reason. The write also asks for the league code typed back.'),
}).describe('What the League settings pages show a commissioner beyond the league itself: who the commissioners are, the league\'s favorite sport leagues (#2709), which never restrict anything, how far ahead their "Coming up soon" email goes, and whether the league can be deleted now.');
export type LeagueSettingsResponse = z.infer<typeof LeagueSettingsResponseSchema>;
export type LeagueEventEmailSettingsResponse = z.infer<typeof LeagueEventEmailSettingsResponseSchema>;

export const SendLeagueInvitationsRequestSchema = z.object({
  emails: z.array(EmailInputSchema).min(1).max(INVITE_EMAILS_PER_SEND_MAX).describe('Email recipients to invite into the league.'),
  message: z.string().max(NOTE_MAX_LENGTH).optional().describe('Optional commissioner note included with the invitation email.'),
}).describe('Commissioner request payload for sending direct email invites.');
export type SendLeagueInvitationsRequest = z.infer<typeof SendLeagueInvitationsRequestSchema>;

export const GenerateInviteLinkRequestSchema = z.object({
  expiresInDays: z.number().int().min(1).max(INVITE_LINK_EXPIRY_DAYS_MAX).optional().describe('Optional invite-link lifetime in days.'),
  maxUses: z.number().int().min(0).optional().describe('Optional maximum number of accepted joins. Zero means unlimited use.'),
}).describe('Commissioner request payload for creating a shareable invite link.');
export type GenerateInviteLinkRequest = z.infer<typeof GenerateInviteLinkRequestSchema>;

export const ChangeLeagueMemberRoleRequestSchema = z.object({
  role: z
    .enum([LeagueRole.COMMISSIONER, LeagueRole.MEMBER])
    .describe('Target membership role after the change. Commissioner grants league-administration access.'),
}).describe('Commissioner-managed membership role update payload.');
export type ChangeLeagueMemberRoleRequest = z.infer<typeof ChangeLeagueMemberRoleRequestSchema>;

const AcceptInvitationRequestSchema = z.object({
  inviteCode: z.string().min(1).describe('Invite code from the invite URL or invitation email.'),
  teamName: UpdateSquadRequestSchema.shape.name.describe('Name for the joiner\'s team, unique in the league. Left out, the team keeps the name the league gives it on joining (after the member, made unique).'),
  teamIconKey: UpdateSquadRequestSchema.shape.iconKey.describe('Built-in team icon for the joiner\'s team, from the curated PoolMaster team icon catalog. Left out, the team keeps its icon.'),
}).describe('Authenticated invitation-acceptance payload. The membership, the team and its chosen name and icon are written together or not at all.');
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

// #202 — the copy-season request schema is gone with the `copy-season` route.

// --- Response Sub-schemas ---

/**
 * A league. The canonical League shape (#202 step 3.4).
 *
 * This was two schemas and five viewer fields: `LeagueDetailDto` was a pure view variant of
 * `LeagueSummaryDto`, and the reason the webapp grew a `toLeagueSummary()` that hand-projected
 * one down to the other field by field. One schema now serves both.
 *
 * **It carries no viewer context** (access rule A8). Gone: `memberType`,
 * `leagueRelationship` and `isRootAdmin`. Those made the DTO a function of *who asked* —
 * two requesters got different values for the same league, which is not a value of the
 * entity, defeats caching, and was the seed of the admin/member DTO split this pass exists
 * to undo. `isRootAdmin` was the worst of the three: a global property of the User,
 * repeated on every row of every list.
 *
 * The viewer's context arrives once per league, on the league-context call
 * (`LeagueContextResponse`), and once for the leagues list, as `LeagueMembership[]` beside
 * the leagues.
 */
export const LeagueDtoSchema = z.object({
  id: z.string().describe('Internal league identifier used for authenticated management APIs.'),
  leagueCode: z.string().describe('Stable short code used in bookmarkable league-home routes and invite context.'),
  name: z.string().describe('Primary display name for the league.'),
  description: z.string().nullable().optional().describe('Optional short league description.'),
  status: LeagueStatusSchema,
  iconKey: LeagueIconKeySchema
    .describe('Selected built-in league icon key from the curated PoolMaster icon catalog.'),
  createdAt: z.iso.datetime().optional().describe('League creation timestamp in ISO 8601 format.'),
  cupName: z.string().describe('The league championship\'s name, shown after its year: "2026 Big Dawgs Cup".'),
  platformPointsProfileId: z.uuid().describe('The points profile every open cup and the open championship year score on; the championship profiles list describes it. Standard at creation.'),
  platformChampionshipProfileId: z.uuid().describe('Which finishes the open championship year counts; the championship profiles list describes it. All contests at creation.'),
  hallOfLameVisible: z.boolean().describe('Whether the record book shows its Hall of Lame rows: most 2nds, 4ths and last places, and the longest drought. On at creation.'),
  planEntitlements: PlanEntitlementsDtoSchema.describe(
    'The league\'s plan and what it allows now: its caps and features. Premium at creation. The app shows the plan\'s name to commissioners only; members only meet its effects.',
  ),
  planRenewsAt: z.iso.datetime().describe('The league\'s plan renewal date: six months after signup, unless a root admin extended it. Whether a gift still runs is giftEndsAt, not this date.'),
  giftEndsAt: z.iso.datetime().nullable().describe('When the league\'s gifted plan (previewPlan on listLeaguePlans) ends, while the gift runs: its renewal date is ahead and the league is on that plan. Null when no gift runs, whatever planRenewsAt says.'),
  eventEmailDelivery: z.enum(EventEmailDelivery).describe('How the league\'s commissioners hear about upcoming events: PER_EVENT, a "Coming up soon" and a "Ready for contests" email for each event (the default); WEEKLY_DIGEST, one Monday email listing the next two weeks\' events instead.'),
  championshipSwitch: z.enum(LeagueFeatureSwitch).describe('Whether the league championship shows (#2667): ON (the default) or OFF, set by a commissioner. While OFF its standings are hidden and its year still closes; `planEntitlements.switchedOff` lists the features it takes away.'),
  cupsSwitch: z.enum(LeagueFeatureSwitch).describe('Whether the league\'s cups and trophy shelf show (#2667): ON (the default) or OFF, set by a commissioner. While OFF they are hidden and cups are still crowned; `planEntitlements.switchedOff` lists the features it takes away.'),
}).describe('A league. Returned wherever a league is read — the selector, league home, and root-admin management rows are the same object.');
export type LeagueDto = z.infer<typeof LeagueDtoSchema>;

/**
 * The User↔League edge (#202 step 3.4).
 *
 * `LeagueMemberDto` is gone: it was this edge with three `User` columns flattened onto it
 * (`email`, `firstName`, `lastName`) and the rest of the user dropped, produced by a service
 * with no repository ports doing a raw Prisma join. Two shapes for one edge, and the flat one
 * could not answer "is this member active" or "what is their timezone" without a second call.
 *
 * The edge now **embeds the canonical `UserDto`**, which is what
 * `docs/DOMAIN-OPERATIONS.md` says an edge does: a member reads peer users through the league
 * join, and returns the full object per working rule 3. This is not viewer context — whose
 * league it is does not change who its members are — so A8 does not apply to it.
 */
export const LeagueMembershipDtoSchema = z.object({
  id: z.string().describe('Membership record identifier.'),
  leagueId: z.string().describe('League that owns the membership.'),
  userId: z.string().describe('User account attached to the membership.'),
  role: z
    .enum([LeagueRole.COMMISSIONER, LeagueRole.MEMBER])
    .describe('Current league role for the user.'),
  status: z
    .enum([LeagueMembershipStatus.ACTIVE, LeagueMembershipStatus.INACTIVE])
    .describe('Membership lifecycle state.'),
  joinedAt: DateTimeSchema.describe('When the user joined the league.'),
  createdAt: DateTimeSchema.describe('When the membership record was created.'),
  updatedAt: DateTimeSchema.describe('When the membership record was last updated.'),
  user: MemberUserDtoSchema.describe('The member, by id and name only.'),
}).describe('A membership of a user in a league, with the member embedded.');
export type LeagueMembershipDto = z.infer<typeof LeagueMembershipDtoSchema>;

export const EmailMessageStatusSchema = z.enum(EmailMessageStatus).describe(
  'Where one email stands: QUEUED waiting to be sent, SENDING being sent, SENT accepted by the mail '
  + 'service, DELIVERED reached the recipient\'s mail server, BOUNCED refused for good by that server, '
  + 'COMPLAINED marked as spam by the recipient, FAILED not sent after every try or rejected by the mail '
  + 'service, SKIPPED not sent (see the skip reason).',
);

export const EmailSkipReasonSchema = z.enum(EmailSkipReason).describe(
  'Why an email was not sent: EMAIL_DISABLED email is switched off, TEMPLATE_DISABLED this kind of '
  + 'email is switched off, NOT_ALLOWED_IN_ENVIRONMENT the address may not be emailed here, SUPPRESSED '
  + 'the address bounced for good or marked an earlier email as spam, OPTED_OUT the recipient turned '
  + 'this kind of email off, NOT_IN_PLAN the league\'s plan does not include this email.',
);

/** Where an invitation stands, league or team-owner alike, as the API works it out (#2411). */
export const InvitationStateSchema = z.enum(InvitationState).describe(
  'Where the invitation stands, worked out by the API: PENDING waits on the person invited, ACTIVE is a join link that can still be used, ACCEPTED was '
  + 'used up, REVOKED was cancelled, EXPIRED is a pending invitation past its expiresAt. Expiry is '
  + 'never stored; show this value rather than comparing expiresAt with the clock.',
);

export const LeagueInvitationDtoSchema = z.object({
  id: z.string().describe('Invitation record identifier.'),
  leagueId: z.string().describe('League that owns the invitation.'),
  email: z.string().nullable().optional().describe('Email recipient for direct email invites. Link invites omit this field.'),
  inviteCode: z.string().describe('Shareable invitation code used in URLs and acceptance requests.'),
  inviteType: z
    .enum([InviteType.EMAIL, InviteType.LINK])
    .describe('Invitation delivery mode, such as EMAIL or LINK.'),
  status: InvitationStateSchema,
  canAccept: z.boolean().describe('Whether its link still works: neither used up, revoked nor expired.'),
  canResend: z.boolean().describe('Whether it can be sent again: an email invite not yet accepted or revoked, expired or not.'),
  canRevoke: z.boolean().describe('Whether it can be revoked: not yet accepted or revoked, expired or not.'),
  currentUses: z.number().int().describe('How many times the invitation has already been accepted.'),
  sentBy: MemberUserDtoSchema.nullable().describe('The commissioner who sent the invite or made the link, by id and name only, whether or not they are still in the league; a resend by someone else does not change it; null only once their account is deleted.'),
  expiresAt: DateTimeSchema.nullable().optional().describe('When the invite stops being valid, if it expires.'),
  emailStatus: EmailMessageStatusSchema.nullable().describe(
    'Where the latest email of an email invite stands; null for a join link, which has no email, and for an email invite whose email is over 30 days old, once the outbox has deleted it.',
  ),
  emailSkipReason: EmailSkipReasonSchema.nullable().describe(
    'Why the latest email of an email invite was not sent; null unless emailStatus is SKIPPED.',
  ),
  hasEmailProblem: z.boolean().describe('Whether the latest email of an email invite has a problem the commissioner should act on (#4391): it failed, bounced or was marked as spam, or was not sent because the address is on the suppression list. False for a join link, and for an email still going out, delivered, or held back by a setting, a plan or the recipient. A client shows this and never works it out from `emailStatus` and `emailSkipReason`, which it only words.'),
  createdAt: DateTimeSchema.describe('Invitation creation timestamp.'),
  updatedAt: DateTimeSchema.describe('Last invitation update timestamp.'),
}).describe('Invitation record returned from commissioner invite-management APIs.');
export type LeagueInvitationDto = z.infer<typeof LeagueInvitationDtoSchema>;

export const InvitationPreviewResponseSchema = z.object({
  invitation: z.object({
    inviteCode: z.string().describe('Invitation code currently being previewed.'),
    status: InvitationStateSchema,
    canAccept: z.boolean().describe('Whether the invitation can still be accepted; when false, `status` says why not.'),
    league: z.object({
      id: z.string().describe('League ID associated with the invitation.'),
      leagueCode: z.string().describe('Bookmarkable short code for the invited league.'),
      name: z.string().describe('Display name for the invited league.'),
    }).describe('Minimal league identity shown before accepting the invite.'),
  }).describe('Public invitation preview shown before or after authentication.'),
}).describe('Invitation preview payload used by `/invite/<inviteCode>` flows.');
export type InvitationPreviewResponse = z.infer<typeof InvitationPreviewResponseSchema>;

// --- Responses ---

export const LeagueResponseSchema = z.object({
  league: LeagueDtoSchema,
}).describe('Single-league response.');
export type LeagueResponse = z.infer<typeof LeagueResponseSchema>;

export const LeagueEventEmailSettingsResponseSchema = LeagueResponseSchema.extend({
  favoriteSportLeagueIds: LeagueSettingsResponseSchema.shape.favoriteSportLeagueIds,
}).describe('The league as its event email settings save leaves it, with the favorites as saved: every value the favorites form holds.');

/**
 * The league-context call (#202 step 3.4, access rule A8).
 *
 * This is the ONE response that carries the viewer's relationship to a league, and it carries
 * it as the canonical edges rather than as flags: the viewer's `LeagueMembership` in this
 * league, and their `SquadMembership` in it, each only while it is active. The client fetches this once on league selection
 * and holds it for the session, so every league-scoped response after it — squads, members,
 * contests, entries — carries none.
 *
 * `null` for either edge means the viewer holds none now. A root admin reading a league they do not
 * belong to, or have left, is the case that produces a null membership.
 *
 * Answers ride beside the edges: `managesLeague` (#2943), whether the viewer may run the
 * league's commissioner tools, by the rule the commissioner routes enforce; and
 * `seesSetupGuide` (#2962), whether they hold an active commissioner membership of their own,
 * which the setup guide follows; `changeRefusal` (#4382), why the league takes no changes now;
 * and `canLeave` and `canActivate` (#4382), each answered by its own write's rule. A
 * client reads them rather than working them out from the league's status, the membership role and
 * the user.
 */
export const LeagueContextResponseSchema = z.object({
  league: LeagueDtoSchema,
  membership: LeagueMembershipDtoSchema.nullable()
    .describe("The viewer's active membership in this league, or null when they hold none, one that has ended included. It is never an INACTIVE one, so a membership here says the viewer is an active member; compare no status."),
  squadMembership: SquadMembershipDtoSchema.nullable()
    .describe("The viewer's active squad membership within this league, or null when they hold none, one that has ended included. It is never an INACTIVE one, so `squadMembership.squadId` is the viewer's own team; compare no status."),
  seesSetupGuide: z.boolean()
    .describe("Whether the viewer is shown the league's setup guide: they hold an active COMMISSIONER membership of their own. A root admin who manages the league without one is not. A client reads the setup guide only when this is true."),
  managesLeague: z.boolean()
    .describe("Whether the viewer may manage this league, by the rule the commissioner routes enforce: a root admin, or an active member whose role is COMMISSIONER. A client offers commissioner tools from this and works out no rule of its own."),
  squadName: z.string().nullable()
    .describe("The name of the squad in squadMembership, or null when squadMembership is null. The league menu names the viewer's team from it."),
  changeRefusal: z.enum(LeagueChangeRefusal).nullable()
    .describe("Why this league takes no changes now, by the same rule its writes refuse by: 409 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, or 409 LEAGUE_INACTIVE from the ones that invite, add or replace someone; null while it takes them. LEAGUE_INACTIVE: the league has been inactivated. A client turns the league's member and commissioner writes off with this reason, and sends a viewer away from an edit page, while it is set. Don't use for: leaving, activating or deleting the league (`canLeave`, `canActivate`; `getLeagueSettings`' `deleteRefusal`), cancelling an invitation (its own `canRevoke`: an inactive league still cancels them), expanding a contest as a root admin (allowed), or whether the viewer may manage it (`managesLeague`)."),
  canLeave: z.boolean()
    .describe("Whether the viewer can leave this league now: they hold an active membership in it and the league takes changes. A client offers Leave league only when this is true. The write still refuses the league's last active commissioner (LEAGUE_LAST_COMMISSIONER_REQUIRED)."),
  canActivate: z.boolean()
    .describe("Whether the viewer can activate this league now: they manage it and it is inactive. A client offers Activate league when this is true."),
}).describe("A league together with the viewer's own membership edges in it. Fetched once per league; nothing else repeats this context.");
export type LeagueContextResponse = z.infer<typeof LeagueContextResponseSchema>;

/**
 * The leagues list — the one inherently multi-league surface, and so the one exception A8
 * allows. The viewer's relationship differs per league, and the selector must show which of
 * your leagues you run, so the relationship travels as a SET: one `LeagueMembership[]`
 * beside the leagues, not a field repeated on every row.
 */
export const LeagueListResponseSchema = z.object({
  leagues: z.array(LeagueDtoSchema).describe('The caller\'s leagues, newest first (by when each was created); a client keeps this order.'),
  memberships: z.array(LeagueMembershipDtoSchema)
    .describe("The viewer's own memberships, one per returned league."),
  commissionerLeagueIds: z.array(z.string())
    .describe("The returned leagues where the viewer holds an active COMMISSIONER membership, of any status, in `leagues` order. The league selector labels these; a client works out no rule of its own."),
  offeredLeagueIds: z.array(z.string())
    .describe("The returned leagues the league selector and the leagues page offer, in `leagues` order (#3169): every active league, and an inactive one only to its commissioner. A client lists these and filters nothing."),
  runningLeagueIds: z.array(z.string())
    .describe("The active returned leagues the viewer runs, in `leagues` order (#3169): where Create contest and Start take the viewer."),
  runsOnlyInactiveLeagues: z.boolean()
    .describe('Whether the viewer runs at least one returned league and every one is inactive (#3169), so Start says why it offers none.'),
}).describe('League-list response, with the viewer\'s memberships once as an array.');
export type LeagueListResponse = z.infer<typeof LeagueListResponseSchema>;

export const LeagueMembersResponseSchema = z.object({
  members: z.array(LeagueMembershipDtoSchema).describe('The league\'s active members in the order they joined, first member first; a client keeps this order.'),
}).describe('League-members response. Each member is the membership edge with the user embedded.');
export type LeagueMembersResponse = z.infer<typeof LeagueMembersResponseSchema>;

export const LeagueMembershipResponseSchema = z.object({
  membership: LeagueMembershipDtoSchema,
}).describe('Single league-membership response.');

export const AcceptInvitationResponseSchema = z.object({
  membership: LeagueMembershipDtoSchema.describe('The joiner\'s membership, new or active again.'),
  league: z.object({
    name: z.string().describe('The league\'s name, for the join\'s confirmation.'),
  }).describe('The league they joined.'),
}).describe('A join by invite code: the membership, and the league it is in.');

export const SendLeagueInvitationsResponseSchema = z.object({
  sent: z.array(LeagueInvitationDtoSchema).describe('Invitations created, each with its email queued or skipped.'),
  skippedMembers: z.array(z.string()).describe('Emails skipped because they already belong to the league.'),
  skippedDuplicates: z.array(z.string()).describe('Emails skipped because they were duplicated in the request or invite set.'),
}).describe('League invitation-send response.');
export type SendLeagueInvitationsResponse = z.infer<typeof SendLeagueInvitationsResponseSchema>;

const LeagueSetupGuideStepDtoSchema = z.object({
  step: z.enum(LeagueSetupStep).describe('The step: INVITE_MEMBERS, REVIEW_SETTINGS or CREATE_CONTEST.'),
  isDone: z.boolean().describe('Whether the step is done, worked out by the API from the league\'s rows.'),
  doneBy: z.enum(LeagueSetupStepDoneBy).nullable().describe('The fact that made the step done, null while it is not: MEMBERS_JOINED, EMAILS_INVITED or JOIN_LINK_READY for INVITE_MEMBERS (in that order of preference); SETTINGS_CONFIRMED; CONTEST_SET_UP.'),
}).describe('One step of a league\'s setup guide (#2705).');

const LeagueSetupGuideDtoSchema = z.object({
  isShown: z.boolean().describe('Whether League Home shows the guide to its commissioners: false once every step is done, once a commissioner dismissed it, or while the league is inactive. The web shows exactly this.'),
  steps: z.array(LeagueSetupGuideStepDtoSchema).describe('The guide\'s steps, in the order it lists them. Any step may be done first.'),
}).describe('A new league\'s setup guide for its commissioners (#2705).');
export type LeagueSetupGuideDto = z.infer<typeof LeagueSetupGuideDtoSchema>;

export const LeagueSetupGuideResponseSchema = z.object({
  guide: LeagueSetupGuideDtoSchema,
}).describe('League setup guide response.');

export const GenerateInviteLinkResponseSchema = z.object({
  invitation: LeagueInvitationDtoSchema,
}).describe('Generated invite-link response.');
export type GenerateInviteLinkResponse = z.infer<typeof GenerateInviteLinkResponseSchema>;

export const ListLeagueInvitationsResponseSchema = z.object({
  invitations: z.array(LeagueInvitationDtoSchema).describe(
    'The league\'s outstanding invitations, newest first: every invitation not yet accepted, cancelled or used up, email invite or join link. One past its expiresAt is listed with status EXPIRED until it is accepted or cancelled; Resend Invite renews an email invite.',
  ),
  joinLinkId: z.string().nullable().describe(
    'The join link to share: the newest join link still usable (status PENDING), one of `invitations`; null when the league has none. Older join links keep working until cancelled and are listed with the rest.',
  ),
  sendRefusal: z.enum(InvitationSendRefusal).nullable().describe(`Why the league can send no more invitation emails now, which every send and resend refuses by: DAILY_LIMIT_REACHED once it has sent the ${String(INVITATION_EMAILS_PER_LEAGUE_DAY_MAX)} one league may in a US Eastern day, league and co-owner invitations together. Null while it can still send at least one.`),
}).describe('Commissioner list of a league\'s pending invitations.');
export type ListLeagueInvitationsResponse = z.infer<typeof ListLeagueInvitationsResponseSchema>;

export const ResendLeagueInvitationResponseSchema = z.object({
  invitation: LeagueInvitationDtoSchema.describe('The renewed invitation, with its new invite code and expiry.'),
}).describe('Resent email-invitation response.');
export type ResendLeagueInvitationResponse = z.infer<typeof ResendLeagueInvitationResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
// Each name becomes `components.schemas.<name>` and an importable generated type. There is
// one league shape to import — `LeagueDto` — because #202 step 3.4 collapsed the summary and
// detail variants into it.
registerSchema('CreateLeagueRequest', CreateLeagueRequestSchema);
registerSchema('DeleteLeagueRequest', DeleteLeagueRequestSchema);
registerSchema('UpdateLeagueDetailsRequest', UpdateLeagueDetailsRequestSchema);
registerSchema('UpdateLeagueChampionshipSettingsRequest', UpdateLeagueChampionshipSettingsRequestSchema);
registerSchema('UpdateLeagueEventEmailSettingsRequest', UpdateLeagueEventEmailSettingsRequestSchema);
registerSchema('LeagueSettingsResponse', LeagueSettingsResponseSchema);
registerSchema('LeagueEventEmailSettingsResponse', LeagueEventEmailSettingsResponseSchema);
registerSchema('SendLeagueInvitationsRequest', SendLeagueInvitationsRequestSchema);
registerSchema('GenerateInviteLinkRequest', GenerateInviteLinkRequestSchema);
registerSchema('ChangeLeagueMemberRoleRequest', ChangeLeagueMemberRoleRequestSchema);
registerSchema('AcceptInvitationRequest', AcceptInvitationRequestSchema);
registerSchema('LeagueDto', LeagueDtoSchema);
registerSchema('LeagueMembershipDto', LeagueMembershipDtoSchema);
registerSchema('EmailMessageStatus', EmailMessageStatusSchema);
registerSchema('EmailSkipReason', EmailSkipReasonSchema);
registerSchema('InvitationState', InvitationStateSchema);
registerSchema('LeagueInvitationDto', LeagueInvitationDtoSchema);
registerSchema('InvitationPreviewResponse', InvitationPreviewResponseSchema);
registerSchema('LeagueResponse', LeagueResponseSchema);
registerSchema('LeagueContextResponse', LeagueContextResponseSchema);
registerSchema('LeagueListResponse', LeagueListResponseSchema);
registerSchema('LeagueMembersResponse', LeagueMembersResponseSchema);
registerSchema('LeagueMembershipResponse', LeagueMembershipResponseSchema);
registerSchema('AcceptInvitationResponse', AcceptInvitationResponseSchema);
registerSchema('SendLeagueInvitationsResponse', SendLeagueInvitationsResponseSchema);
registerSchema('LeagueSetupGuideStepDto', LeagueSetupGuideStepDtoSchema);
registerSchema('LeagueSetupGuideDto', LeagueSetupGuideDtoSchema);
registerSchema('LeagueSetupGuideResponse', LeagueSetupGuideResponseSchema);
registerSchema('GenerateInviteLinkResponse', GenerateInviteLinkResponseSchema);
registerSchema('ListLeagueInvitationsResponse', ListLeagueInvitationsResponseSchema);
registerSchema('ResendLeagueInvitationResponse', ResendLeagueInvitationResponseSchema);
