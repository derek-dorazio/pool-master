/**
 * PLAN_CONFIG (#944): what each league plan allows, its two caps and the plan each feature
 * starts at. Root admins change it on the Plans page; every core-api task sees a save within the
 * settings refresh. The plan entitlements service is its only reader.
 */

import { PlanConfigSchema, type PlanConfig } from '@poolmaster/shared/dto';
import { LeaguePlan, PlanCap, findFallingPlanLimit } from '@poolmaster/shared/domain';
import { defineSettingsGroup } from '../platform/settings-group';
import { PublicReadPath } from '../../core/public-cache';

/** The stored shape, plus what a JSON schema can't say: no cap falls as the plan rises. */
const PlanSettingsSchema = PlanConfigSchema.superRefine((config, context) => {
  for (const cap of Object.values(PlanCap)) {
    const falling = findFallingPlanLimit(config.caps[cap]);
    if (falling) {
      context.addIssue({
        code: 'custom',
        path: ['caps', cap, falling],
        message: `${cap} on ${falling} is below the plan beneath it; a limit never falls as the plan rises.`,
      });
    }
  }
});

export const PLAN_SETTINGS = defineSettingsGroup<PlanConfig>({
  key: 'PLAN_CONFIG',
  title: 'Plans',
  description: 'What each league plan allows: its caps, and the plan each feature starts at.',
  // The public Plans page reads this group (`listLeaguePlans`).
  publicReads: [PublicReadPath.PLANS],
  schema: PlanSettingsSchema,
  // Derek's plan matrix (2026-10-24, the #931 plan §3): every plan capped, the all-years summary and
  // record book from Premium, the other pages from Pro. The emails follow what they cost to send
  // (Derek 2027-01-01, #4543): a contest's opening and results are free, the ones that go out over
  // and over (automatic reminders, who entered, standings) start at Premium, the rest at Pro.
  defaults: () => ({
    caps: {
      ENTRIES_PER_CONTEST: { FREE: 20, PRO: 50, PREMIUM: 100, PLATINUM: 500 },
      SPORTS_LEAGUES_PER_YEAR: { FREE: 5, PRO: 15, PREMIUM: 30, PLATINUM: 50 },
    },
    features: {
      EMAIL_CONTEST_OPENED: LeaguePlan.FREE,
      EMAIL_CONTEST_ENTRY_COMPLETED: LeaguePlan.PRO,
      EMAIL_CONTEST_RESULTS: LeaguePlan.FREE,
      EMAIL_CONTEST_STARTED_SUMMARY: LeaguePlan.PREMIUM,
      EMAIL_CONTEST_ENTRY_REMINDER: LeaguePlan.PREMIUM,
      EMAIL_CONTEST_ENTRY_REMINDER_SEND: LeaguePlan.PRO,
      EMAIL_CONTEST_STANDINGS: LeaguePlan.PREMIUM,
      EMAIL_EVENT_COMING_UP: LeaguePlan.PRO,
      EMAIL_EVENT_READY_FOR_CONTESTS: LeaguePlan.PRO,
      EMAIL_CONTEST_NOT_OPEN: LeaguePlan.PRO,
      EMAIL_YEAR_IN_REVIEW: LeaguePlan.PRO,
      EMAIL_LEAGUE_MEMBER_JOINED: LeaguePlan.PRO,
      CUP_STANDINGS: LeaguePlan.PRO,
      CHAMPIONSHIP: LeaguePlan.PRO,
      TROPHY_SHELF: LeaguePlan.PRO,
      CUP_SETTINGS: LeaguePlan.PRO,
      PAST_YEARS: LeaguePlan.PRO,
      ALL_TIME_SUMMARY: LeaguePlan.PREMIUM,
      RECORD_BOOK: LeaguePlan.PREMIUM,
    },
  }),
});
