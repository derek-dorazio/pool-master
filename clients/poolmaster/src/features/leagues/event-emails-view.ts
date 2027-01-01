import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { EventEmailDelivery, PlanFeature, type Sport } from '@poolmaster/contract';
import type { LeagueDto, SportLeagueDto } from '@/lib/api';
import { hasPlanFeature } from '@/features/plans/plan-features';

/** The emails the league's choice of sport leagues decides (#851): "Coming up soon" and "Ready for contests". */
export const EVENT_EMAIL_FEATURES = [PlanFeature.EMAIL_EVENT_COMING_UP, PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS] as const;

/** Whether the league's plan sends either upcoming-event email, so choosing sport leagues means something. */
export function hasEventEmails(league: Pick<LeagueDto, 'planEntitlements'>): boolean {
  return EVENT_EMAIL_FEATURES.some((feature) => hasPlanFeature(league, feature));
}

/** Whether the plan offers the weekly digest: it replaces "Coming up soon", so it starts on that email's plan. */
export function hasWeeklyDigest(league: Pick<LeagueDto, 'planEntitlements'>): boolean {
  return hasPlanFeature(league, PlanFeature.EMAIL_EVENT_COMING_UP);
}

/** The two ways commissioners can get the event emails, in the order the edit page offers them. */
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

/** Which of the two upcoming-event emails the league's plan sends; each starts on its own plan. */
function eventEmailsInPlan(league: Pick<LeagueDto, 'planEntitlements'>) {
  return {
    comingUp: hasPlanFeature(league, PlanFeature.EMAIL_EVENT_COMING_UP),
    ready: hasPlanFeature(league, PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS),
  };
}

/** League settings' line on the emails the plan sends, so it never promises one the league won't get. */
function describeEventEmailsSection(league: Pick<LeagueDto, 'planEntitlements'>): string {
  const { comingUp, ready } = eventEmailsInPlan(league);
  if (comingUp && ready) return displayString('page.leagues.eventEmailsSectionBoth');
  return comingUp ? displayString('page.leagues.eventEmailsSectionComingUp') : displayString('page.leagues.eventEmailsSectionReady');
}

/**
 * The Favorite sports page's line (#2709): what favorites do, and on a plan with event emails
 * which emails go for them, so it never promises one the league won't get. `comingUpDays` is the
 * API's lead time of the "Coming up soon" email, already formatted.
 */
export function describeFavoriteSportsPage(league: Pick<LeagueDto, 'planEntitlements'>, comingUpDays: string): string {
  if (!hasEventEmails(league)) return displayString('page.leagues.favoriteSportsPageNoEmails');
  const { comingUp, ready } = eventEmailsInPlan(league);
  if (comingUp && ready) return displayString('page.leagues.eventEmailsPageBoth', { days: comingUpDays });
  return comingUp ? displayString('page.leagues.eventEmailsPageComingUp', { days: comingUpDays }) : displayString('page.leagues.eventEmailsPageReady');
}

/** League settings' line on the Favorite sports card: what favorites do, and the emails the plan sends for them. */
export function describeFavoriteSportsSection(league: Pick<LeagueDto, 'planEntitlements'>): string {
  return hasEventEmails(league) ? describeEventEmailsSection(league) : displayString('page.leagues.favoriteSportsSectionNoEmails');
}

export interface EventEmailSport {
  sport: Sport;
  name: string;
  sportLeagues: { id: string; name: string }[];
}

/**
 * The active sport leagues a league can hear about, in groups by sport. The API lists sport leagues
 * in the platform's order (by sport, then each league's place), so the groups and their leagues keep
 * it (#3140). Within its sport's group a sport league goes by its own name.
 */
export function groupEventEmailSportLeagues(sportLeagues: readonly SportLeagueDto[]): EventEmailSport[] {
  const active = sportLeagues.filter((sportLeague) => sportLeague.isActive);
  const groups = new Map<Sport, EventEmailSport>();
  for (const sportLeague of active) {
    const group = groups.get(sportLeague.sport) ?? { sport: sportLeague.sport, name: enumLabel('Sport', sportLeague.sport), sportLeagues: [] };
    group.sportLeagues.push({ id: sportLeague.id, name: sportLeague.name });
    groups.set(sportLeague.sport, group);
  }
  return [...groups.values()];
}

/**
 * What League settings says of the league's favorites (#2709): none (every sport league comes
 * first alike and is emailed about) or how many.
 */
export function describeFavoriteSportLeagues(favoriteSportLeagueIds: readonly string[]): string {
  if (favoriteSportLeagueIds.length === 0) {
    return displayString('page.leagues.favoriteSportsNone');
  }
  return displayString('page.leagues.favoriteSportsSome', { count: favoriteSportLeagueIds.length });
}
