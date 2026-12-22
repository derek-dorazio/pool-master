/**
 * The typed `details` of the error codes that carry them (#3557), each a published component, so
 * the generated contract types them and `errorDetailsOf` (`@poolmaster/contract/error-details`)
 * parses them by code. A code carries details only with a reader of them
 * (`rules/service-rules.md` §7 *Error Handling*); a 400's validation issues are not in this table.
 */
import { z } from 'zod';
import { PlanFeature, SyncProviderChangeBlocker, SyncProviderChangeState } from '@poolmaster/contract';
import { registerSchema } from './schema-registry';
import { StrandedClutchCardsShape } from './sport-catalog.dto';

/** 403 PLAN_FEATURE_NOT_INCLUDED and LEAGUE_FEATURE_SWITCHED_OFF: the feature refused, never a plan (#948). */
const PlanFeatureRefusalDetailsSchema = z.object({
  feature: z.enum(PlanFeature).describe('The feature the league\'s plan lacks, or its commissioners switched off.'),
}).describe('The details of 403 PLAN_FEATURE_NOT_INCLUDED and LEAGUE_FEATURE_SWITCHED_OFF.');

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
registerSchema('ClutchCardsRunningDetails', ClutchCardsRunningDetailsSchema);
registerSchema('ProviderSwitchNotReadyDetails', ProviderSwitchNotReadyDetailsSchema);

export type PlanFeatureRefusalDetails = z.infer<typeof PlanFeatureRefusalDetailsSchema>;
export type ClutchCardsRunningDetails = z.infer<typeof ClutchCardsRunningDetailsSchema>;
export type ProviderSwitchNotReadyDetails = z.infer<typeof ProviderSwitchNotReadyDetailsSchema>;
