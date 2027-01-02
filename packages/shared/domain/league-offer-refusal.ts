import { LeagueOfferRefusal } from '@poolmaster/contract';

/**
 * Why one league cannot set up an offer, or null when nothing of the league's refuses it (#4566):
 * it already runs the contest, with no game of the offer's slots left to make another on
 * (`isOfferingTaken`), then its plan has no room for the offer's sports league that year
 * (`isOverSportLeagueCap`). The two reasons of the league's own that `createContest` refuses by, so
 * Start offers exactly what create takes. The contest it already runs is said first: it is the one
 * with a page to open.
 * Don't use for: whether the offer's event takes contests at all. Use `eventPageOfferRefusal`.
 */
export function leagueOfferRefusal({ isAlreadyRunning, isOverPlanCap }: { isAlreadyRunning: boolean; isOverPlanCap: boolean }): LeagueOfferRefusal | null {
  if (isAlreadyRunning) return LeagueOfferRefusal.ALREADY_RUNNING;
  return isOverPlanCap ? LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED : null;
}
