/**
 * The typed `details` of the error codes that carry them (#3557), each a published component, so
 * the generated contract types them and `errorDetailsOf` (`@poolmaster/contract/error-details`)
 * parses them by code. A code carries details only with a reader of them
 * (`rules/service-rules.md` §7 *Error Handling*); a 400's validation issues are not in this table.
 */
import { z } from 'zod';
import { PlanFeature, RefusalOffer, SyncProviderChangeBlocker, SyncProviderChangeState } from '@poolmaster/contract';
import type { AcceptInvitationRequest, CreateLeagueRequest } from './leagues.dto';
import { registerSchema } from './schema-registry';
import { StrandedClutchCardsShape } from './sport-catalog.dto';
import type { CreateSquadRequest, UpdateSquadRequest } from './squads.dto';

/**
 * The member a refusal about one field of the request it refused carries (#4312): `field`, the
 * request body's own property name. Each code names one field, checked where it is made against the
 * request type of every route that answers the code (`'name' satisfies keyof (A | B)`: a key of
 * each), so renaming the property does not compile. Two routes that spell it differently are two
 * codes. Read through `refusedFieldOf`, never by code.
 */
const refusedFieldShape = <const F extends string>(field: F) => ({
  field: z.literal(field).describe('The property of the refused request body the refusal is about, spelled as the request schema spells it.'),
});

/**
 * The member a refusal with a next step carries (#4312): the action it offers this viewer. Read
 * through `refusalOfferOf`, never by code.
 */
const RefusalOfferShape = {
  offers: z.enum(RefusalOffer).nullable().describe('The next step offered to this viewer, sent only when they may take it: SEE_PLANS opens the league\'s Plan page, OPEN_CHAMPIONSHIP_SETTINGS its Championship settings page. Null when they may take none, such as a member refused for the league\'s plan.'),
};

/** 403 PLAN_FEATURE_NOT_INCLUDED and LEAGUE_FEATURE_SWITCHED_OFF: the feature refused, never a plan (#948), and the way to it. */
const PlanFeatureRefusalDetailsSchema = z.object({
  feature: z.enum(PlanFeature).describe('The feature the league\'s plan lacks, or its commissioners switched off.'),
  ...RefusalOfferShape,
}).describe('The details of 403 PLAN_FEATURE_NOT_INCLUDED and LEAGUE_FEATURE_SWITCHED_OFF.');

/** 409 PLAN_SPORTS_LEAGUE_LIMIT_REACHED: the way to a plan with more room. */
const PlanLimitRefusalDetailsSchema = z.object({
  ...RefusalOfferShape,
}).describe('The details of 409 PLAN_SPORTS_LEAGUE_LIMIT_REACHED.');

/** 409 LEAGUE_CODE_CONFLICT and 400 LEAGUE_CODE_RESERVED, on creating a league. */
const LeagueCodeRefusalDetailsSchema = z.object({
  ...refusedFieldShape('leagueCode' satisfies keyof CreateLeagueRequest),
}).describe('The details of 409 LEAGUE_CODE_CONFLICT and 400 LEAGUE_CODE_RESERVED.');

/** 400 SQUAD_NAME_TAKEN, on creating and renaming a team. */
const SquadNameRefusalDetailsSchema = z.object({
  ...refusedFieldShape('name' satisfies keyof (CreateSquadRequest | UpdateSquadRequest)),
}).describe('The details of 400 SQUAD_NAME_TAKEN.');

/** 400 LEAGUE_INVITATION_TEAM_NAME_TAKEN: the joiner's own team name, on accepting an invitation. */
const InvitationTeamNameRefusalDetailsSchema = z.object({
  ...refusedFieldShape('teamName' satisfies keyof AcceptInvitationRequest),
}).describe('The details of 400 LEAGUE_INVITATION_TEAM_NAME_TAKEN.');

/** 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING and PROVIDER_CLUTCH_CARD_RUNNING: the Clutch Cards the change would strand. */
const ClutchCardsRunningDetailsSchema = z.object({
  ...StrandedClutchCardsShape,
}).describe('The details of 409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING and PROVIDER_CLUTCH_CARD_RUNNING: the Clutch Cards not yet final that the refused change would leave unable to score, rate or tier their players.');

/** 409 PROVIDER_SWITCH_NOT_READY: what holds the sync change back, as its preview says. */
const ProviderSwitchNotReadyDetailsSchema = z.object({
  state: z.enum(SyncProviderChangeState).describe('CHECKING: the re-map onto the new provider league is queued or running; BLOCKED: `blockers` hold it back.'),
  blockers: z.array(z.enum(SyncProviderChangeBlocker)).describe('What holds the change back, each with its fix as its display string; empty while CHECKING.'),
  ...StrandedClutchCardsShape,
}).describe('The details of 409 PROVIDER_SWITCH_NOT_READY: the state and blockers of the change, and the Clutch Cards it would strand (blocker CLUTCH_CARD_RUNNING), as its preview answers them.');

registerSchema('PlanFeatureRefusalDetails', PlanFeatureRefusalDetailsSchema);
registerSchema('PlanLimitRefusalDetails', PlanLimitRefusalDetailsSchema);
registerSchema('LeagueCodeRefusalDetails', LeagueCodeRefusalDetailsSchema);
registerSchema('SquadNameRefusalDetails', SquadNameRefusalDetailsSchema);
registerSchema('InvitationTeamNameRefusalDetails', InvitationTeamNameRefusalDetailsSchema);
registerSchema('ClutchCardsRunningDetails', ClutchCardsRunningDetailsSchema);
registerSchema('ProviderSwitchNotReadyDetails', ProviderSwitchNotReadyDetailsSchema);

export type PlanFeatureRefusalDetails = z.infer<typeof PlanFeatureRefusalDetailsSchema>;
export type PlanLimitRefusalDetails = z.infer<typeof PlanLimitRefusalDetailsSchema>;
export type LeagueCodeRefusalDetails = z.infer<typeof LeagueCodeRefusalDetailsSchema>;
export type SquadNameRefusalDetails = z.infer<typeof SquadNameRefusalDetailsSchema>;
export type InvitationTeamNameRefusalDetails = z.infer<typeof InvitationTeamNameRefusalDetailsSchema>;
export type ClutchCardsRunningDetails = z.infer<typeof ClutchCardsRunningDetailsSchema>;
export type ProviderSwitchNotReadyDetails = z.infer<typeof ProviderSwitchNotReadyDetailsSchema>;
