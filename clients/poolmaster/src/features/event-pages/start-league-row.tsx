import { displayString } from '@poolmaster/contract/display-strings';
import { assertNever, LeagueOfferRefusal, PlanCap } from '@poolmaster/contract';
import type { GetContestOfferingAtSlotResponse, EventPageOfferDto, LeagueDto } from '@/lib/api';
import { useContestOfferingAtSlotQuery } from '@/features/contests/use-contest-offering-at-slot-query';
import { buildLeagueAdminContestPath, buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { actionOf, rowValueOf, SectionRow, type ActionData } from '@/features/shared/ui';
import { eventPageOfferCopy, type EventPageCopy } from './event-page-copy';
import { buildStartDestination, type StartRequest } from './start-path';

type OfferInLeague = { copy: EventPageCopy; league: LeagueDto; offer: EventPageOfferDto };

/** What a row says and leads to when the API says the league cannot set the offer up, by its reason. */
function refusedRow({ copy, league: { leagueCode, planEntitlements }, offer }: OfferInLeague, refusal: LeagueOfferRefusal, existingContestId: string | null, testId: string): { facts: string; actions?: ActionData } {
  switch (refusal) {
    case LeagueOfferRefusal.ALREADY_RUNNING:
      return {
        facts: displayString('page.eventPages.startAlreadyHas', { contestType: eventPageOfferCopy(copy, offer).contestTypeName, name: copy.name }),
        actions: existingContestId === null ? undefined : actionOf.goes({ label: displayString('page.eventPages.startView'), testId: `${testId}-view`, to: buildLeagueAdminContestPath(leagueCode, existingContestId) }),
      };
    case LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED:
      return {
        facts: displayString('page.eventPages.startPlanCapUsed', { cap: String(planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR]), year: String(offer.nextSlot.championshipYear) }),
        actions: actionOf.goes({ label: displayString('page.eventPages.startSeePlans'), testId: `${testId}-plans`, to: buildLeagueAdminPlanPath(leagueCode) }),
      };
    default:
      return assertNever(refusal);
  }
}

/** What a row does with the API's answer: set the offer up, open the contest the league already has, or not this year. */
function answeredRow(given: OfferInLeague, { existingContestId, setUpRefusal }: GetContestOfferingAtSlotResponse, request: StartRequest, testId: string) {
  return setUpRefusal === null
    ? { to: buildStartDestination(given.league.leagueCode, request, given.offer) }
    : refusedRow(given, setUpRefusal, existingContestId, testId);
}

/**
 * One league the viewer runs, as a place to start the offer. It leads nowhere until the API has
 * answered whether the league can set the offer up, so it is never a link on a guess.
 */
export function StartLeagueRow({ request, ...given }: OfferInLeague & { request: StartRequest }) {
  const { league, offer } = given;
  const query = useContestOfferingAtSlotQuery({ leagueId: league.id, templateId: offer.template.id, seasonSlotId: offer.nextSlot.seasonSlotId });
  const testId = `start-league-${league.leagueCode}`;
  return (
    <SectionRow
      name={league.name}
      testId={testId}
      // A check that failed runs again from its own row, which is the league's only way on.
      actions={query.isError ? actionOf.opens({ label: displayString('page.shared.buttonRetry'), opens: () => void query.refetch(), testId: `${testId}-retry` }) : undefined}
      {...rowValueOf(query, () => ({}))}
      {...(query.data === undefined ? {} : answeredRow(given, query.data, request, testId))}
    />
  );
}
