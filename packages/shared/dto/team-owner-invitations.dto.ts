import { z } from 'zod';
import { registerSchema } from './schema-registry';
import {
  INVITATION_EMAILS_PER_LEAGUE_DAY_MAX,
  InvitationSendRefusal,
  LeagueRole,
  TeamIconKey as TeamIconKeyEnum,
  type TeamIconKey,
  NAME_MAX_LENGTH,
} from '@poolmaster/shared/domain';
import { InvitationStateSchema } from './leagues.dto';
import { DateTimeSchema, EmailInputSchema, SignupLocaleInputSchema, SignupTimeZoneInputSchema, NewPasswordInputSchema, UsernameInputSchema } from './common.dto';

const TeamIconKeyValues = Object.values(TeamIconKeyEnum) as [TeamIconKey, ...TeamIconKey[]];

export const CreateSquadOwnerInvitationRequestSchema = z.object({
  email: EmailInputSchema.describe('Email address for the intended co-owner.'),
}).describe('Request payload for inviting an additional co-owner to a team.');
export type CreateSquadOwnerInvitationRequest = z.infer<
  typeof CreateSquadOwnerInvitationRequestSchema
>;

export const ReplaceSquadOwnerRequestSchema = z.object({
  email: EmailInputSchema.describe('Email address for the replacement owner.'),
}).describe('Request payload for replacing an existing active owner on a team.');
export type ReplaceSquadOwnerRequest = z.infer<typeof ReplaceSquadOwnerRequestSchema>;

export const AcceptTeamOwnerInvitationRequestSchema = z.object({
  inviteCode: z.string().min(1).describe('Team-owner invitation code from the invite URL or email.'),
}).describe('Authenticated team-owner invitation acceptance payload.');
export type AcceptTeamOwnerInvitationRequest = z.infer<
  typeof AcceptTeamOwnerInvitationRequestSchema
>;

export const TeamOwnerInvitationDtoSchema = z.object({
  id: z.uuid(),
  leagueId: z.uuid(),
  squadId: z.uuid(),
  email: z.email(),
  inviteCode: z.string(),
  status: InvitationStateSchema,
  canRevoke: z.boolean().describe('Whether it can be revoked: not yet accepted or revoked, expired or not.'),
  invitedBy: z.uuid().nullable().describe('Who sent it; null once that account is deleted.'),
  expiresAt: DateTimeSchema.optional().nullable(),
  replacementForUserId: z.uuid().optional().nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
  team: z.object({
    id: z.uuid(),
    name: z.string(),
    iconKey: z.enum(TeamIconKeyValues),
  }),
}).describe('Pending or historical team-owner invitation record.');
export type TeamOwnerInvitationDto = z.infer<typeof TeamOwnerInvitationDtoSchema>;

export const TeamOwnerInvitationResponseSchema = z.object({
  invitation: TeamOwnerInvitationDtoSchema,
}).describe('Single team-owner invitation response.');
export type TeamOwnerInvitationResponse = z.infer<typeof TeamOwnerInvitationResponseSchema>;

export const TeamOwnerInvitationListResponseSchema = z.object({
  invitations: z.array(TeamOwnerInvitationDtoSchema),
  sendRefusal: z.enum(InvitationSendRefusal).nullable().describe(`Why the league can send no more invitation emails now, which every send and resend refuses by: DAILY_LIMIT_REACHED once it has sent the ${String(INVITATION_EMAILS_PER_LEAGUE_DAY_MAX)} one league may in a US Eastern day, league and co-owner invitations together. Null while it can still send at least one.`),
}).describe('League-scoped list of team-owner invitations.');
export type TeamOwnerInvitationListResponse = z.infer<
  typeof TeamOwnerInvitationListResponseSchema
>;

export const TeamOwnerInvitationPreviewResponseSchema = z.object({
  invitation: z.object({
    inviteCode: z.string(),
    status: InvitationStateSchema,
    canAccept: z.boolean().describe('Whether the invitation can still be accepted; when false, `status` says why not.'),
    league: z.object({
      id: z.uuid(),
      leagueCode: z.string(),
      name: z.string(),
    }),
    team: z.object({
      id: z.uuid(),
      name: z.string(),
      iconKey: z.enum(TeamIconKeyValues),
    }),
    roleAfterAccept: z
      .enum([LeagueRole.MEMBER])
      .describe('League role applied when the invitation is accepted.'),
  }),
}).describe('Public preview payload for a team-owner invitation.');
export type TeamOwnerInvitationPreviewResponse = z.infer<
  typeof TeamOwnerInvitationPreviewResponseSchema
>;

/**
 * Register and accept a team-owner invitation in one request (#217).
 *
 * The flow for an invited email that has **no PoolMaster account**. `inviteOwner` already handles
 * the other case: when the email belongs to an existing user it provisions them onto the squad
 * immediately and returns the invitation `ACCEPTED`, so there is nothing to accept. The
 * pending-then-accept path exists only for a stranger, and `acceptTeamOwnerInvitation` cannot
 * serve them because it requires an authenticated caller.
 *
 * **There is no `email` field, and that is the design.** The account is created with the address
 * the commissioner invited, taken from the invitation. A squad-owner invitation grants league
 * membership, so honouring whoever completes the flow would let a forwarded link admit an
 * unintended person. Settled with the repo owner: bind to the invited email.
 */
export const RegisterWithTeamOwnerInvitationRequestSchema = z.object({
  inviteCode: z.string().min(1).describe('Invite code from the team-owner invitation URL.'),
  username: UsernameInputSchema
    .describe('Unique login identifier chosen by the invitee. The account email is not chosen here — it is the address the invitation was sent to.'),
  password: NewPasswordInputSchema
    .describe('Plaintext password chosen during registration.'),
  firstName: z
    .string()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe('First name captured for the account profile. Also names the invitee on the squad roster.'),
  lastName: z
    .string()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe('Last name captured for the account profile.'),
  timezone: SignupTimeZoneInputSchema,
  locale: SignupLocaleInputSchema,
}).describe('Registers a new account against a pending team-owner invitation and accepts it, joining the league and the squad in one request.');
export type RegisterWithTeamOwnerInvitationRequest = z.infer<
  typeof RegisterWithTeamOwnerInvitationRequestSchema
>;

// --- Published contract (#192) -------------------------------------------------
// These shapes are served by BOTH squads/routes.ts and team-invitations/routes.ts, so
// both modules convert together. TeamOwnerInvitationDto is the canonical invitation
// shape; the frontend imports it rather than deriving from a response map.
registerSchema('CreateSquadOwnerInvitationRequest', CreateSquadOwnerInvitationRequestSchema);
registerSchema('ReplaceSquadOwnerRequest', ReplaceSquadOwnerRequestSchema);
registerSchema('AcceptTeamOwnerInvitationRequest', AcceptTeamOwnerInvitationRequestSchema);
registerSchema(
  'RegisterWithTeamOwnerInvitationRequest',
  RegisterWithTeamOwnerInvitationRequestSchema,
);
registerSchema('TeamOwnerInvitationDto', TeamOwnerInvitationDtoSchema);
registerSchema('TeamOwnerInvitationResponse', TeamOwnerInvitationResponseSchema);
registerSchema('TeamOwnerInvitationListResponse', TeamOwnerInvitationListResponseSchema);
registerSchema('TeamOwnerInvitationPreviewResponse', TeamOwnerInvitationPreviewResponseSchema);
