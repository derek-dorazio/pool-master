import { LeagueOfferRefusal } from '@poolmaster/contract';

/**
 * Why one league cannot set up an offer, or null when nothing of the league's refuses it (#4566):
 * it already runs a contest of the same setup on the offer's slots (`contestsRunningOnSlots`), then
 * its plan has no room for the offer's sports league that year (`isOverSportLeagueCap`). The two
 * reasons of the league's own that `createContest` refuses by, so Start never offers what create
 * refuses for them. Interim until #4611: Start holds back more than create does in one case, since an offering names
 * no game and squares on any one game of the slot count as already running, while `createContest`
 * takes squares on another of its games. Start then shows the contest it has, and Create contest
 * is where the other game is chosen. The contest it already runs is said first: it is the one with a page to open.
 * Don't use for: whether the offer's event takes contests at all. Use `eventPageOfferRefusal`.
 */
export function leagueOfferRefusal({ existingContestId, isOverPlanCap }: { existingContestId: string | null; isOverPlanCap: boolean }): LeagueOfferRefusal | null {
  if (existingContestId !== null) return LeagueOfferRefusal.ALREADY_RUNNING;
  return isOverPlanCap ? LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED : null;
}
