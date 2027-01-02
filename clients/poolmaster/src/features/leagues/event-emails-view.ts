import { displayString } from '@poolmaster/contract/display-strings';
import { EventEmailDelivery, PlanFeature, type LeaguePlan } from '@poolmaster/contract';
import type { LeagueDto } from '@/lib/api';
import { planUnlocking } from '@/features/plans/plan-features';

/** Whether the league's plan sends the upcoming-event emails, so choosing sport leagues means something. */
function hasEventEmails(league: Pick<LeagueDto, 'planEntitlements'>): boolean {
  return league.planEntitlements.favoriteSportEmailsUnlockedBy === null;
}

/** The plan that unlocks the weekly digest, or null when the league's plan offers it: it replaces the event notices, so it starts on their plan. */
export function weeklyDigestUnlockedBy(league: Pick<LeagueDto, 'planEntitlements'>): LeaguePlan | null {
  return planUnlocking(league, PlanFeature.EMAIL_EVENT_NOTICES);
}

/** The two ways commissioners can get the event emails, in the order the page offers them. */
export const EVENT_EMAIL_DELIVERIES = [EventEmailDelivery.PER_EVENT, EventEmailDelivery.WEEKLY_DIGEST] as const;

export const EVENT_EMAIL_DELIVERY_COPY: Record<EventEmailDelivery, { label: string; description: string }> = {
  PER_EVENT: {
    get label() {
      return displayString('page.leagues.eventEmailsPerEventLabel');
    },
    get description() {
      return displayString('page.leagues.eventEmailsPerEventDescription');
    },
  },
  WEEKLY_DIGEST: {
    get label() {
      return displayString('page.leagues.eventEmailsDigestLabel');
    },
    get description() {
      return displayString('page.leagues.eventEmailsDigestDescription');
    },
  },
};

/**
 * The Favorite sports page's line (#2709): what favorites do, and on a plan with event emails
 * that they go for them, so it never promises one the league won't get. `comingUpDays` is the
 * API's lead time of the "Coming up soon" email, already formatted.
 */
export function describeFavoriteSportsPage(league: Pick<LeagueDto, 'planEntitlements'>, comingUpDays: string): string {
  if (!hasEventEmails(league)) return displayString('page.leagues.favoriteSportsPageNoEmails');
  return displayString('page.leagues.eventEmailsPageEmails', { days: comingUpDays });
}
