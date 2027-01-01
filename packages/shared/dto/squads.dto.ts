import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { NAME_MAX_LENGTH, LeagueRole, SquadChangeRefusal, SquadStatus, TeamIconKey as TeamIconKeyEnum, type TeamIconKey } from '@poolmaster/shared/domain';
import { DateTimeSchema } from './common.dto';
import { MemberUserDtoSchema } from './users.dto';

const TeamIconKeyValues = Object.values(TeamIconKeyEnum) as [TeamIconKey, ...TeamIconKey[]];
const SquadStatusValues = Object.values(SquadStatus) as [SquadStatus, ...SquadStatus[]];

export const CreateSquadRequestSchema = z.object({
  name: z.string().min(1).max(NAME_MAX_LENGTH).optional().describe('Squad display name.'),
  iconKey: z.enum(TeamIconKeyValues).optional().describe('Selected built-in team icon key from the curated PoolMaster team icon catalog.'),
}).describe('Request payload for creating a squad within a league.');
export type CreateSquadRequest = z.infer<typeof CreateSquadRequestSchema>;

export const UpdateSquadRequestSchema = z.object({
  name: z.string().min(1).max(NAME_MAX_LENGTH).optional().describe('Updated squad display name.'),
  iconKey: z.enum(TeamIconKeyValues).optional().describe('Updated built-in team icon key from the curated PoolMaster team icon catalog.'),
}).describe('Patch payload for updating a squad.');
export type UpdateSquadRequest = z.infer<typeof UpdateSquadRequestSchema>;

/**
 * The User↔Squad edge (#202 step 3.4).
 *
 * It embeds the member as a `MemberUserDto`, their id and the name to show. It once embedded
 * the whole `UserDto`, which sent every member's email and account settings to every other
 * member; a member list needs only the name.
 */
export const SquadMembershipDtoSchema = z.object({
  id: z.uuid(),
  squadId: z.uuid(),
  leagueId: z.uuid(),
  userId: z.uuid(),
  user: MemberUserDtoSchema.describe('The member, by id and name only.'),
  status: z.enum(['ACTIVE', 'INACTIVE']).describe('Squad membership status.'),
  joinedAt: DateTimeSchema.describe('When the user joined the squad.'),
  createdAt: DateTimeSchema.describe('When the squad membership record was created.'),
  updatedAt: DateTimeSchema.describe('When the squad membership record was last updated.'),
}).describe('Squad membership summary.');
export type SquadMembershipDto = z.infer<typeof SquadMembershipDtoSchema>;

/**
 * One owner of a squad, as a squad read lists them: the edge with the owner's role in the
 * squad's league (#1202), so a team page can name a commissioner owner without reading the
 * league's whole roster.
 */
const SquadOwnerDtoSchema = SquadMembershipDtoSchema.extend({
  leagueRole: z
    .enum([LeagueRole.COMMISSIONER, LeagueRole.MEMBER])
    .nullable()
    .describe('The owner\'s role in the squad\'s league; null only if they hold no membership there.'),
  canPromote: z.boolean().describe('Whether the owner\'s league seat may be made commissioner (#3134): an active member. Only a viewer who manages the league may do it.'),
  canDemote: z.boolean().describe('Whether the owner\'s league seat may be made a member (#3134): an active commissioner. The write still refuses demoting the last active commissioner (LEAGUE_LAST_COMMISSIONER_REQUIRED).'),
}).describe('A squad owner: the squad membership with the owner\'s league role.');
export type SquadOwnerDto = z.infer<typeof SquadOwnerDtoSchema>;

/**
 * A squad. The canonical Squad shape.
 *
 * **It carries no viewer context** (#202 step 3.4, access rule A8). Gone: `teamRelationship`
 * — `{ leagueMember, owner, commissioner }` — and `isRootAdmin`. The viewer's relationship to
 * a squad is their `SquadMembership` in it, which the league-context call already delivers
 * once, and `isRootAdmin` is a property of the cached `UserDto`.
 *
 * `my-team-page.tsx` is the evidence these were residue: it found the viewer's own squad with
 * `teams.find(t => t.teamRelationship.owner)` — fetching every squad in the league to scan a
 * per-row viewer flag, where the viewer's own `SquadMembership` answers it directly.
 */
export const SquadDtoSchema = z.object({
  id: z.uuid(),
  leagueId: z.uuid(),
  name: z.string().describe('Squad display name.'),
  iconKey: z.enum(TeamIconKeyValues).describe('Selected built-in team icon key from the curated PoolMaster team icon catalog.'),
  status: z
    .enum(SquadStatusValues)
    .describe('The team\'s status: INACTIVE once its last owner leaves or a commissioner inactivates it, ACTIVE again when an owner is seated.'),
  changeRefusal: z
    .enum(SquadChangeRefusal)
    .nullable()
    .describe('Why the team takes no changes now (#4384), or null while it takes them: SQUAD_INACTIVE for an inactive team. An edit of the team, a co-owner invitation and an owner\'s replacement refuse by the same rule with the same code. The league\'s own reason is on the league.'),
  memberCount: z.number().int().describe('How many active owners the squad has: the length of `members`.'),
  hasCommissioner: z.boolean().describe('Whether one of the squad\'s active owners is an active commissioner of its league (#4390).'),
  createdAt: DateTimeSchema.describe('When the squad was created.'),
  updatedAt: DateTimeSchema.describe('When the squad was last updated.'),
  members: z.array(SquadOwnerDtoSchema).describe('The squad\'s active owners, in join order, each with its user and league role; an owner who left is not listed (#4390). Empty for a team nobody owns now.'),
}).describe('A squad within a league. Returned wherever a squad is read.');
export type SquadDto = z.infer<typeof SquadDtoSchema>;

export const SquadResponseSchema = z.object({
  squad: SquadDtoSchema,
}).describe('Single-squad response.');
export type SquadResponse = z.infer<typeof SquadResponseSchema>;

export const SquadListResponseSchema = z.object({
  squads: z.array(SquadDtoSchema),
}).describe('Squad-list response.');
export type SquadListResponse = z.infer<typeof SquadListResponseSchema>;

const SquadSummaryDtoSchema = z.object({
  id: z.uuid().describe('Squad identifier.'),
  name: z.string().describe('The squad\'s current name.'),
}).describe('One squad to pick from a list: its id and name.');
export type SquadSummaryDto = z.infer<typeof SquadSummaryDtoSchema>;

export const SquadNameListResponseSchema = z.object({
  squads: z.array(SquadSummaryDtoSchema).describe('Every squad of the league, active and inactive, oldest first.'),
}).describe('A league\'s squads by name.');

export const SquadMembershipResponseSchema = z.object({
  membership: SquadMembershipDtoSchema,
}).describe('Single squad-membership response.');
export type SquadMembershipResponse = z.infer<typeof SquadMembershipResponseSchema>;

// --- Published contract (#192) -------------------------------------------------
// See version.dto.ts for the convention. SquadDto is the canonical squad shape; the
// frontend imports it rather than deriving from ListLeagueSquadsResponses. There is no
// relationship component any more — A8 took the viewer context off the entity.
registerSchema('SquadMembershipDto', SquadMembershipDtoSchema);
registerSchema('SquadOwnerDto', SquadOwnerDtoSchema);
registerSchema('SquadDto', SquadDtoSchema);
registerSchema('SquadResponse', SquadResponseSchema);
registerSchema('SquadListResponse', SquadListResponseSchema);
registerSchema('SquadSummaryDto', SquadSummaryDtoSchema);
registerSchema('SquadNameListResponse', SquadNameListResponseSchema);
registerSchema('SquadMembershipResponse', SquadMembershipResponseSchema);
registerSchema('CreateSquadRequest', CreateSquadRequestSchema);
registerSchema('UpdateSquadRequest', UpdateSquadRequestSchema);
