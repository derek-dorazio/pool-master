import { queryOptions } from '@tanstack/react-query';
import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { leagueReads } from '@/features/leagues/league-cache';
import { customerLeagueReads } from '@/features/root-admin/use-customers-query';
import { formatAndList } from '@/features/shared/ui';
import { getLeaguePlanUsageOptions, updateLeaguePlanMutation, type PlanChangeDto } from '@/lib/api';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { leaguePlanUsageReads } from '../use-league-plan-usage-query';

type MovePlanRequest = { path: { id: string }; body: { plan: LeaguePlan } };

/** What a move would stop and lock (#972), a line each, as the API worked it out. A higher plan stops nothing, so it has none. */
function movePlanLines({ contestsOverEntries, entriesLimit, hiddenFeatures, plan: to, sportLeaguesOver }: PlanChangeDto): readonly string[] {
  const plan = enumLabel('LeaguePlan', to);
  return [
    ...(entriesLimit === null ? [] : [
      displayString('page.plans.leaguePlanKeepEntries', { count: contestsOverEntries.length, plan, limit: entriesLimit }),
      ...contestsOverEntries.map(({ entryCount, name }) => displayString('page.plans.leaguePlanContestEntries', { count: entryCount, name })),
    ]),
    ...(sportLeaguesOver === null ? [] : [displayString('page.plans.leaguePlanSportLeaguesOver', {
      count: sportLeaguesOver.sportLeagueIds.length,
      year: String(sportLeaguesOver.championshipYear),
      plan,
      limit: sportLeaguesOver.limit,
    })]),
    ...(hiddenFeatures.length === 0 ? [] : [
      displayString('page.plans.leaguePlanLockedOn', { plan, features: formatAndList(hiddenFeatures.map((feature) => enumLabel('PlanFeature', feature))) }),
      displayString('page.plans.leaguePlanTheyComeBack'),
    ]),
  ];
}

/**
 * Moves a league to another plan, from its card on the Plan page. It asks first: the question
 * reads again what this move would do now, and is not offered when the API no longer lists the
 * move, since the league is then on that plan already.
 */
export const movePlanWrite = apiWrite(updateLeaguePlanMutation, {
  // The usage read says what each move from the plan the league is on would do, so a move makes
  // it stale too. Root admin's league list shows each league's plan.
  invalidates: (answer) => [...leagueReads(answer.league), ...leaguePlanUsageReads(answer.league.id), ...customerLeagueReads()],
  saved: (answer) => ({ title: displayString('page.plans.leaguePlanMoved', { name: answer.league.name, plan: enumLabel('LeaguePlan', answer.league.planEntitlements.plan) }), tone: 'success' }),
  refused: { fallback: displayString('page.plans.leaguePlanWeCouldNot') },
  asks: {
    title: (request) => displayString('page.plans.leaguePlanMoveToQuestion', { plan: enumLabel('LeaguePlan', request.body.plan) }),
    confirmLabel: (request) => displayString('page.plans.leaguePlanMoveTo', { plan: enumLabel('LeaguePlan', request.body.plan) }),
    consequence: askedConsequence({
      read: ({ body, path }: MovePlanRequest) => queryOptions({
        ...getLeaguePlanUsageOptions({ path }),
        select: ({ planChanges }) => new Map(planChanges.map((change) => [change.plan, change])).get(body.plan) ?? null,
      }),
      words: (change) => ({
        lead: displayString('page.plans.leaguePlanPlanChangesAre'),
        lines: change === null ? [] : movePlanLines(change),
        notOffered: change === null ? displayString('page.plans.leaguePlanAlreadyOn') : undefined,
      }),
    }),
  },
  log: { feature: 'league-plan-page', action: 'league.plan.move' },
});
