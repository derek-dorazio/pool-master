/**
 * League plan DTOs (#945): what a plan allows, as a league carries it and as the plan comparison
 * lists it. Both come from core-api's plan entitlements service, so the app never works out a
 * plan's caps or features itself.
 */
import { z } from 'zod';
import { registerSchema } from './schema-registry';
import { LeaguePlan, LeaguePlanPricing, PlanCap, PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import { GIFT_EXTENSION_MONTHS_MAX } from '@poolmaster/shared/domain';
import { BillingConfigSchema } from './config.dto';

const PlanLimitSchema = z.number().int().nullable().describe('The most the plan allows, or null for unlimited.');

export const PlanCapsDtoSchema = z.object({
  ENTRIES_PER_CONTEST: PlanLimitSchema.describe('Entries per contest, drafts included, or null for unlimited.'),
  SPORTS_LEAGUES_PER_YEAR: PlanLimitSchema.describe(
    'Different sports leagues among the league\'s contests in a calendar year, or null for unlimited.',
  ),
} satisfies Record<PlanCap, typeof PlanLimitSchema>).describe('Each cap\'s limit on one plan.');
export type PlanCapsDto = z.infer<typeof PlanCapsDtoSchema>;

/** What one plan allows, the same on a league's entitlements and on the plan list. */
const PlanTermsShape = {
  plan: z.enum(LeaguePlan).describe('The plan, lowest first: FREE, PRO, PREMIUM, PLATINUM.'),
  caps: PlanCapsDtoSchema,
  features: z.array(z.enum(PlanFeature)).describe(
    'Every feature the plan has, in `PlanFeature` order. A feature a plan lacks is locked, never deleted.',
  ),
  commissionerSelectable: z.boolean().describe(
    'Whether a commissioner may move a league to the plan now. False for a plan not offered yet (PLATINUM), which only a root admin may set.',
  ),
};

export const PlanEntitlementsDtoSchema = z.object({
  ...PlanTermsShape,
  switchedOff: z.array(z.enum(PlanFeature)).describe(
    'The plan\'s features a commissioner switched off for the league (#2667), in `PlanFeature` order: left out of `features`, so a screen can say they are off rather than not in the plan. Empty for a plan read on its own.',
  ),
  lockedFeatures: z.array(z.object({
    feature: z.enum(PlanFeature),
    unlockedBy: z.enum(LeaguePlan).describe('The lowest plan that has the feature.'),
  })).describe(
    'Every feature the plan leaves out, each with the plan that unlocks it (#4510), in `PlanFeature` order: what a locked setting\'s "Included with Pro." names. A feature switched off is in the plan, so it is in `switchedOff` and not here.',
  ),
  favoriteSportEmailsUnlockedBy: z.enum(LeaguePlan).nullable().describe(
    'The lowest plan with an email about the events of the league\'s favorite sports (#851), or null when the league\'s plan already has one.',
  ),
}).describe('What a league on one plan may do, from the current plan settings.');
export type PlanEntitlementsDto = z.infer<typeof PlanEntitlementsDtoSchema>;

const PlanAdditionsDtoSchema = z.object({
  comparedWith: z.enum(LeaguePlan).nullable().describe('The plan below, which this one adds to, or null for the lowest plan, which lists everything it has.'),
  caps: z.array(z.object({ cap: z.enum(PlanCap), limit: PlanLimitSchema })).describe('Each cap whose limit differs from the plan below\'s, with this plan\'s limit, in `PlanCap` order.'),
  features: z.array(z.enum(PlanFeature)).describe('The features this plan has and the plan below lacks, in `PlanFeature` order.'),
}).describe('What a plan adds to the plan below it (#4510): what its card lists.');

const ComparedPlanDtoSchema = z.object({
  ...PlanTermsShape,
  pricing: z.enum(LeaguePlanPricing).describe('What the plan costs now, as a kind: FREE, or FREE_FOR_NOW for a plan that will have a price and is not charged for yet. There are no amounts yet.'),
  adds: PlanAdditionsDtoSchema,
}).describe('One plan as the plan list compares it: what it allows, what kind of price it has and what it adds to the plan below.');
export type ComparedPlanDto = z.infer<typeof ComparedPlanDtoSchema>;

const PlanFeatureGroupDtoSchema = z.object({
  group: z.enum(PlanFeatureGroup),
  features: z.array(z.enum(PlanFeature)).min(1).describe('The features in the group, in `PlanFeatureOrder` (A to Z by their names).'),
  featureCount: z.number().int().min(1).describe('How many features the group has: the total in "4 of 11".'),
  planCounts: z.array(z.object({
    plan: z.enum(LeaguePlan),
    includedCount: z.number().int().min(0).describe('How many of the group\'s features the plan has.'),
  })).describe('How many of the group\'s features each plan has, lowest plan first, for the comparison\'s one line while the group is folded.'),
}).describe('One group of plan features (#2110): the plan pages list a group\'s features under its name, or count them on one line.');
export type PlanFeatureGroupDto = z.infer<typeof PlanFeatureGroupDtoSchema>;

export const LeaguePlanListResponseSchema = z.object({
  plans: z.array(ComparedPlanDtoSchema).describe('Every plan, lowest first, for comparing them.'),
  featureGroups: z.array(PlanFeatureGroupDtoSchema).describe('Every feature group that has features, in `PlanFeatureGroupOrder` (emails, championships, history): which group each feature is in, so the app never keeps that list itself.'),
  previewPeriodMonths: z.number().int().min(1).describe(
    'How many months of Premium every new league is gifted from signup (#986), before it moves to Free.',
  ),
  previewPlan: z.enum(LeaguePlan).nullable().describe(
    'The plan every new league is gifted from signup for `previewPeriodMonths` (#1614), or null while no preview is offered. The Plans page highlights its column and names the offer only while it is set.',
  ),
  paymentsEnabled: z.boolean().describe('Whether expanding a contest is charged. While false, expanding is free.'),
  expansionPrices: BillingConfigSchema.shape.expansionPrices,
}).describe('What each league plan allows, which plan new leagues are gifted and for how long, and what expanding a contest costs on each plan.');
export type LeaguePlanListResponse = z.infer<typeof LeaguePlanListResponseSchema>;

const ExtendPlanRenewalRequestSchema = z.object({
  months: z.number().int().min(1).max(GIFT_EXTENSION_MONTHS_MAX).describe('How many months from now the gifted plan runs to.'),
}).describe('How far to extend a gifted plan: its renewal date moves to this many months from now, and never earlier than it is.');
export type ExtendPlanRenewalRequest = z.infer<typeof ExtendPlanRenewalRequestSchema>;

export const ExtendRunningPlanRenewalsResponseSchema = z.object({
  extendedCount: z.number().int().describe('How many leagues\' renewal dates moved: every league whose gift still runs and ended sooner.'),
  renewsAt: z.iso.datetime().describe('The renewal date they moved to.'),
}).describe('What extending every running gifted plan did.');
export type ExtendRunningPlanRenewalsResponse = z.infer<typeof ExtendRunningPlanRenewalsResponseSchema>;

export const UpdateLeaguePlanRequestSchema = z.object({
  plan: z.enum(LeaguePlan).describe('The plan to move the league to. It applies at once and costs nothing.'),
}).describe('A league\'s new plan.');
export type UpdateLeaguePlanRequest = z.infer<typeof UpdateLeaguePlanRequestSchema>;

const UpdateCustomerLeaguePlanRequestSchema = z.object({
  plan: UpdateLeaguePlanRequestSchema.shape.plan.optional().describe('The plan to move the league to, any plan a root admin may pick. Left out, the plan is unchanged.'),
  extendRenewalMonths: ExtendPlanRenewalRequestSchema.shape.months.optional().describe('How many months from now the league\'s gifted plan runs to, never earlier than it does now. Left out, the renewal date is unchanged.'),
}).describe('A root admin\'s save of one league on Customers › Leagues (#3132): its plan and its gifted plan\'s end, written together or not at all.');
export type UpdateCustomerLeaguePlanRequest = z.infer<typeof UpdateCustomerLeaguePlanRequestSchema>;

export const OpenContestUsageDtoSchema = z.object({
  contestId: z.uuid(),
  name: z.string().describe('The contest\'s name.'),
  entryCount: z.number().int().min(0).describe('Its entries, drafts included: what the plan\'s `ENTRIES_PER_CONTEST` cap counts.'),
}).describe('One contest still taking entries, with its entries as the entry cap counts them.');
export type OpenContestUsageDto = z.infer<typeof OpenContestUsageDtoSchema>;

export const YearSportLeagueUsageDtoSchema = z.object({
  championshipYear: z.number().int().describe('The championship year, such as 2026.'),
  sportLeagueIds: z.array(z.uuid()).describe('The different sports leagues of the league\'s contests that year, drafts included: what the plan\'s `SPORTS_LEAGUES_PER_YEAR` cap counts.'),
}).describe('One open championship year\'s sports leagues used.');

const PlanCapUsageDtoSchema = z.object({
  ENTRIES_PER_CONTEST: z.number().int().min(0).describe('Entries in the league\'s fullest open contest, drafts included; 0 when none is open.'),
  SPORTS_LEAGUES_PER_YEAR: z.number().int().min(0).describe('Different sports leagues of the league\'s busiest open championship year; 0 when it has none.'),
} satisfies Record<PlanCap, z.ZodNumber>).describe('The most the league uses of each cap now, for the comparison\'s "you use" line.');

const PlansBelowUseDtoSchema = z.object({
  ENTRIES_PER_CONTEST: z.array(z.enum(LeaguePlan)).describe('Plans whose entries per contest are fewer than the league\'s fullest open contest holds, lowest first.'),
  SPORTS_LEAGUES_PER_YEAR: z.array(z.enum(LeaguePlan)).describe('Plans whose sports leagues a year are fewer than the league\'s busiest open championship year uses, lowest first.'),
} satisfies Record<PlanCap, z.ZodType>).describe('For each cap, the plans the league already uses more than (#4293), its own plan included when it is one. The comparison says "you use" under these and compares nothing itself.');

const PlanSportLeaguesOverDtoSchema = z.object({
  championshipYear: z.number().int().describe('The open championship year using the most sports leagues.'),
  sportLeagueIds: z.array(z.uuid()).describe('Its different sports leagues.'),
  limit: z.number().int().describe('The plan\'s sports leagues a year, which that year is over.'),
}).describe('The open championship year over a plan\'s sports leagues a year.');

const PlanChangeDtoSchema = z.object({
  plan: z.enum(LeaguePlan).describe('The plan the league could move to.'),
  selectable: z.boolean().describe('Whether this viewer may move the league to it now: a root admin any plan, a commissioner only a plan offered now (`commissionerSelectable`). The page offers the move on this alone.'),
  isUpgrade: z.boolean().describe('Whether the plan is above the one the league is on.'),
  entriesLimit: z.number().int().nullable().describe('The plan\'s entries per contest when some open contest is over it, else null.'),
  contestsOverEntries: z.array(OpenContestUsageDtoSchema).describe('Open contests holding more entries than the plan takes, fullest first: on that plan they take no new entry. Empty for a higher plan.'),
  sportLeaguesOver: PlanSportLeaguesOverDtoSchema.nullable().describe('The open championship year using more sports leagues than the plan allows, or null: on that plan the year takes no contest in another sports league.'),
  hiddenFeatures: z.array(z.enum(PlanFeature)).describe('Features the league has now and the plan lacks, in `PlanFeature` order: locked on that plan, never deleted. Empty for a higher plan.'),
}).describe('What moving the league to one plan would stop and lock (#3134), worked out by the API so the page only shows it.');

export const LeaguePlanUsageResponseSchema = z.object({
  years: z.array(YearSportLeagueUsageDtoSchema).describe('Each championship year not yet closed that the league has a contest in, oldest first: a closed year takes no new contest, so it no longer counts.'),
  openContests: z.array(OpenContestUsageDtoSchema).describe('Every contest still taking entries, newest first.'),
  fullestOpenContest: OpenContestUsageDtoSchema.nullable().describe('The open contest with the most entries, or null when none is open.'),
  capUsage: PlanCapUsageDtoSchema,
  plansBelowUse: PlansBelowUseDtoSchema,
  planChanges: z.array(PlanChangeDtoSchema).describe('What moving to each other plan would do, lowest plan first; the league\'s own plan is left out.'),
  upgradeTo: z.enum(LeaguePlan).nullable().describe('The plan a refusal for want of room sells (#3960): the lowest plan above the league\'s this viewer may move it to now, or null when there is none. Create contest\'s plan refusal names it; the web picks nothing from `planChanges` for it.'),
}).describe('What a league uses of its plan\'s caps now (#972), and what moving to each other plan would do (#3134), for the commissioner Plan page.');
export type LeaguePlanUsageResponse = z.infer<typeof LeaguePlanUsageResponseSchema>;
export type PlanChangeDto = z.infer<typeof PlanChangeDtoSchema>;

registerSchema('PlanCapsDto', PlanCapsDtoSchema);
registerSchema('YearSportLeagueUsageDto', YearSportLeagueUsageDtoSchema);
registerSchema('PlanEntitlementsDto', PlanEntitlementsDtoSchema);
registerSchema('PlanAdditionsDto', PlanAdditionsDtoSchema);
registerSchema('ComparedPlanDto', ComparedPlanDtoSchema);
registerSchema('PlanFeatureGroupDto', PlanFeatureGroupDtoSchema);
registerSchema('LeaguePlanListResponse', LeaguePlanListResponseSchema);
registerSchema('UpdateLeaguePlanRequest', UpdateLeaguePlanRequestSchema);
registerSchema('UpdateCustomerLeaguePlanRequest', UpdateCustomerLeaguePlanRequestSchema);
registerSchema('ExtendPlanRenewalRequest', ExtendPlanRenewalRequestSchema);
registerSchema('ExtendRunningPlanRenewalsResponse', ExtendRunningPlanRenewalsResponseSchema);
registerSchema('OpenContestUsageDto', OpenContestUsageDtoSchema);
registerSchema('PlanCapUsageDto', PlanCapUsageDtoSchema);
registerSchema('PlansBelowUseDto', PlansBelowUseDtoSchema);
registerSchema('PlanSportLeaguesOverDto', PlanSportLeaguesOverDtoSchema);
registerSchema('PlanChangeDto', PlanChangeDtoSchema);
registerSchema('LeaguePlanUsageResponse', LeaguePlanUsageResponseSchema);
