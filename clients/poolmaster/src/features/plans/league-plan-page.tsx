import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router';
import { PlanCap, PlanFeatureGroup, type LeaguePlan } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { updateLeaguePlan, type LeagueDto, type LeaguePlanUsageResponse, type PlanEntitlementsDto, type PlanFeatureGroupDto } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import { useAuth } from '@/features/auth/auth-context';
import { syncLeagueCaches } from '@/features/leagues/league-cache';
import { buildLeagueAdminPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { Notice, Button, Chip, ErrorState, FactList, formatDateDisplay, formatNumber, HelpTip, LoadingState, PageHeader, SectionBody, SectionCard, SectionNote, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { FeatureList } from './feature-list';
import { PlanCards } from './plan-cards';
import { buildCapUsage, buildPlanChangeEffects, NAMED_CONTEST_LIMIT } from './plan-change';
import { PlanComparisonTable } from './plan-comparison-table';
import { buildFeatureLines } from './plan-highlights';
import { useLeaguePlanUsageQuery } from './use-league-plan-usage-query';
import { useLeaguePlansQuery } from './use-league-plans-query';

/**
 * The league's Plan page (#972): what the league is on and uses now, every plan's card with a
 * button to move there, and the comparison. Commissioners and root admins only; members never
 * see a plan named. Moving confirms inline first, naming what a lower plan would stop and hide.
 */
export function LeaguePlanPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { league } = useLeagueContext(leagueCode);

  // The guard above this page has already loaded the league context.
  if (!league) {
    return null;
  }
  // An inactive league is read-only; its settings page says why Change is unavailable.
  if (!league.isActive) {
    return <Navigate replace to={buildLeagueAdminPath(league.leagueCode)} />;
  }
  return <LeaguePlanView key={league.id} league={league} />;
}

/** The old Choose a plan path (#945) now opens the Plan page. */
export function LeaguePlanEditRedirect() {
  return <Navigate replace to=".." relative="path" />;
}

function LeaguePlanView({ league }: { league: LeagueDto }) {
  const displayPreferences = useDisplayPreferences();
  const queryClient = useQueryClient();
  const plansQuery = useLeaguePlansQuery();
  const usageQuery = useLeaguePlanUsageQuery(league.id);
  const sportLeaguesQuery = useSportLeaguesQuery();
  const { isRootAdmin } = useAuth();
  const [choice, setChoice] = useState<LeaguePlan | null>(null);
  const current = league.planEntitlements;

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (chosen: LeaguePlan) => {
      const response = await updateLeaguePlan({ path: { id: league.id }, body: { plan: chosen } });
      if (!response.data?.league) {
        throwApiError(response.error, 'Plan change response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
      setChoice(null);
    },
    // Root admin's league list shows each league's plan.
    invalidates: [QueryKeys.rootAdmin.manageLeagues],
  });

  const plans = plansQuery.data?.plans;
  const giftPlan = plansQuery.data?.previewPlan;
  const featureGroups = plansQuery.data?.featureGroups ?? [];
  const currentIndex = plans?.findIndex((plan) => plan.plan === current.plan) ?? -1;
  const chosen = plans?.find((plan) => plan.plan === choice) ?? null;
  const sportLeagueNames = new Map((sportLeaguesQuery.data ?? []).map((sportLeague) => [sportLeague.id, sportLeague.name]));

  const choose = (plan: LeaguePlan) => {
    saveMutation.reset();
    setChoice(plan);
  };

  return (
    <section className="space-y-8" data-testid="league-plan-page">
      <PageHeader
        description={displayString('page.plans.leaguePlanWhatTheLeague')}
        title={displayString('page.plans.leaguePlanPlan')}
      />

      {/* Whether the gift still runs, and which plan it gives, are the API's answers (#2417). */}
      {giftPlan ? (
        <p className="text-sm text-muted-foreground" data-testid="league-plan-renews">
          {league.giftEndsAt
            ? displayString('page.plans.leaguePlanGiftedUntil', { plan: enumLabel('LeaguePlan', giftPlan), date: formatDateDisplay(league.giftEndsAt, displayPreferences) })
            : displayString('page.plans.leaguePlanGiftEnded', { plan: enumLabel('LeaguePlan', giftPlan) })}
        </p>
      ) : null}

      <YourLeagueNow
        current={current}
        isError={usageQuery.isError}
        onRetry={() => void usageQuery.refetch()}
        sportLeagueNames={sportLeagueNames}
        usage={usageQuery.data}
      />

      {plansQuery.isLoading ? (
        <LoadingState body={displayString('page.plans.leaguePlanLoadingThePlans')} />
      ) : plansQuery.isError || !plans ? (
        <ErrorState body={displayString('page.plans.leaguePlanWeCouldnT2')} onRetry={() => void plansQuery.refetch()} />
      ) : (
        <>
          {chosen ? (
            <SectionCard headingLevel={3} padded testId="league-plan-confirm" title={displayString('page.plans.leaguePlanMoveToQuestion', { plan: enumLabel('LeaguePlan', chosen.plan) })}>
              <div className="space-y-4">
                <SectionNote tone="default">{displayString('page.plans.leaguePlanPlanChangesAre')}</SectionNote>
                {usageQuery.data ? (
                  <PlanChangeWarnings
                    current={current}
                    featureGroups={featureGroups}
                    sportLeagueNames={sportLeagueNames}
                    target={chosen}
                    usage={usageQuery.data}
                  />
                ) : usageQuery.isError ? (
                  <SectionNote testId="league-plan-confirm-unchecked">
                    {displayString('page.plans.leaguePlanWeCouldnT')}
                  </SectionNote>
                ) : null}
                {saveMutation.isError ? (
                  <Notice data-testid="league-plan-confirm-error" tone="danger">
                    {extractErrorMessage(saveMutation.error, { fallback: displayString('page.plans.leaguePlanWeCouldNot') })}
                  </Notice>
                ) : null}
                <div className="flex flex-wrap gap-3">
                  <Button
                    data-testid="league-plan-confirm-save"
                    disabled={saveMutation.isPending}
                    onClick={() => saveMutation.mutate(chosen.plan)}
                  >
                    {saveMutation.isPending ? displayString('page.plans.leaguePlanSaving') : displayString('page.plans.leaguePlanMoveTo', { plan: enumLabel('LeaguePlan', chosen.plan) })}
                  </Button>
                  <Button
                    data-testid="league-plan-confirm-cancel"
                    disabled={saveMutation.isPending}
                    onClick={() => setChoice(null)}
                    variant="secondary"
                  >
                    {displayString('page.plans.leaguePlanKeep', { plan: enumLabel('LeaguePlan', current.plan) })}
                  </Button>
                </div>
              </div>
            </SectionCard>
          ) : null}

          <PlanCards
            featureGroups={featureGroups}
            plans={plans}
            renderAction={(plan) => {
              if (plan === current.plan) {
                return <Chip className="self-start" data-testid={`league-plan-card-${plan}-current`} tone="active">{displayString('page.plans.leaguePlanYourPlan')}</Chip>;
              }
              // A plan not offered yet (Platinum) only a root admin may set.
              if (!isRootAdmin && plans.find((each) => each.plan === plan)?.commissionerSelectable === false) {
                return <Chip className="self-start" data-testid={`league-plan-card-${plan}-coming-soon`}>{displayString('page.plans.leaguePlanComingSoon')}</Chip>;
              }
              const isHigher = plans.findIndex((each) => each.plan === plan) > currentIndex;
              return (
                <Button
                  data-testid={`league-plan-card-${plan}-move`}
                  disabled={saveMutation.isPending}
                  onClick={() => choose(plan)}
                  variant={isHigher ? 'primary' : 'secondary'}
                >
                  {isHigher ? displayString('page.plans.leaguePlanMoveUpTo', { plan: enumLabel('LeaguePlan', plan) }) : displayString('page.plans.leaguePlanMoveTo', { plan: enumLabel('LeaguePlan', plan) })}
                </Button>
              );
            }}
          />

          <SectionCard bare help={displayString('page.plans.leaguePlanYourPlanIs')} testId="league-plan-compare" title={displayString('page.plans.leaguePlanComparePlans')}>
            <PlanComparisonTable
              capUsage={usageQuery.data ? buildCapUsage(usageQuery.data) : undefined}
              featureGroups={featureGroups}
              highlightedPlan={current.plan}
              initiallyFolded={[PlanFeatureGroup.EMAILS]}
              plans={plans}
            />
          </SectionCard>
        </>
      )}

      <p className="text-xs text-muted-foreground" data-testid="league-plan-lower-note">
        {displayString('page.plans.leaguePlanALowerPlan')}
      </p>
    </section>
  );
}

/** A cap's use against its limit: "2 of 3", or the count alone when the plan has no limit. */
function formatUse(used: number, limit: number | null, locale: string): string {
  return limit === null ? formatNumber(used, locale) : displayString('page.shared.countOf', { n: formatNumber(used, locale), total: formatNumber(limit, locale) });
}

function YourLeagueNow({
  current,
  isError,
  onRetry,
  sportLeagueNames,
  usage,
}: {
  current: PlanEntitlementsDto;
  isError: boolean;
  onRetry: () => void;
  sportLeagueNames: ReadonlyMap<string, string>;
  usage: LeaguePlanUsageResponse | undefined;
}) {
  const { locale } = useDisplayPreferences();
  const fullest = usage?.openContests.reduce<LeaguePlanUsageResponse['openContests'][number] | null>(
    (most, contest) => (most === null || contest.entryCount > most.entryCount ? contest : most),
    null,
  ) ?? null;
  return (
    <SectionCard headingLevel={3} padded testId="league-plan-now" title={displayString('page.plans.leaguePlanYourLeagueNow')}>
      <FactList
        facts={[
          { id: 'plan', label: displayString('page.plans.leaguePlanPlan'), testId: 'league-plan-now-plan', value: enumLabel('LeaguePlan', current.plan) },
          ...(usage
            ? [
                // One row per open championship year, as the API lists them (#2021).
                ...(usage.years.length
                  ? usage.years.map((year) => ({
                    id: `sport-leagues-${String(year.championshipYear)}`,
                    label: displayString('page.plans.leaguePlanSportLeaguesIn', { year: String(year.championshipYear) }),
                    testId: `league-plan-now-sport-leagues-${String(year.championshipYear)}`,
                    value: formatUse(year.sportLeagueIds.length, current.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR], locale),
                    detail: year.sportLeagueIds.map((id) => sportLeagueNames.get(id) ?? displayString('page.plans.leaguePlanASportsLeague2')).join(', '),
                  }))
                  : [{
                    id: 'sport-leagues',
                    label: displayString('page.plans.leaguePlanSportsLeaguesA'),
                    testId: 'league-plan-now-sport-leagues',
                    value: formatUse(0, current.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR], locale),
                    detail: undefined,
                  }]),
                {
                  id: 'entries',
                  label: displayString('page.plans.leaguePlanBiggestOpenContest'),
                  testId: 'league-plan-now-entries',
                  value: fullest
                    ? `${formatUse(fullest.entryCount, current.caps[PlanCap.ENTRIES_PER_CONTEST], locale)} entries`
                    : 'No contest is taking entries',
                  detail: fullest?.name,
                },
              ]
            : []),
        ]}
        layout="columns"
      />
      {usage ? null : isError ? (
        <ErrorState body={displayString('page.plans.leaguePlanWeCouldnT3')} onRetry={onRetry} size="plain" testId="league-plan-now-error" />
      ) : (
        <LoadingState body={displayString('page.plans.leaguePlanLoadingWhatThe')} size="plain" testId="league-plan-now-loading" />
      )}
    </SectionCard>
  );
}

/** What moving to `target` would stop and hide (#972), following *Moving to a lower plan*. */
function PlanChangeWarnings({
  current,
  featureGroups,
  sportLeagueNames,
  target,
  usage,
}: {
  current: PlanEntitlementsDto;
  featureGroups: readonly PlanFeatureGroupDto[];
  sportLeagueNames: ReadonlyMap<string, string>;
  target: PlanEntitlementsDto;
  usage: LeaguePlanUsageResponse;
}) {
  const { locale } = useDisplayPreferences();
  const effects = buildPlanChangeEffects(current, target, usage);
  const label = enumLabel('LeaguePlan', target.plan);
  const named = effects.contestsOverEntries.slice(0, NAMED_CONTEST_LIMIT);
  const more = effects.contestsOverEntries.length - named.length;
  if (!effects.contestsOverEntries.length && !effects.sportLeaguesOver && !effects.hiddenFeatures.length) {
    return null;
  }
  return (
    <div className="space-y-3">
      {effects.entriesLimit !== null ? (
        <>
          <Notice data-testid="league-plan-confirm-entries" tone="warning">
            {displayString('page.plans.leaguePlanKeepEntries', { count: effects.contestsOverEntries.length, plan: label, limit: formatNumber(effects.entriesLimit, locale) })}
          </Notice>
          <SectionCard headingLevel={4} testId="league-plan-confirm-contests" title={displayString('page.plans.leaguePlanOverEntries', { limit: formatNumber(effects.entriesLimit, locale) })}>
            <SectionRows>
              {named.map((contest) => (
                <SectionRow
                  key={contest.contestId}
                  name={contest.name}
                  testId={`league-plan-confirm-contest-${contest.contestId}`}
                  value={displayString('page.plans.leaguePlanEntryCount', { count: contest.entryCount, n: formatNumber(contest.entryCount, locale) })}
                />
              ))}
            </SectionRows>
            {more > 0 ? (
              <SectionBody>
                <SectionNote testId="league-plan-confirm-contests-more">{displayString('page.plans.leaguePlanAndMore', { more: formatNumber(more, locale) })}</SectionNote>
              </SectionBody>
            ) : null}
          </SectionCard>
        </>
      ) : null}
      {effects.sportLeaguesOver ? (
        <Notice data-testid="league-plan-confirm-sport-leagues" tone="warning">
          {displayString('page.plans.leaguePlanSportLeaguesOver', {
            count: effects.sportLeaguesOver.sportLeagueIds.length,
            n: formatNumber(effects.sportLeaguesOver.sportLeagueIds.length, locale),
            year: String(effects.sportLeaguesOver.championshipYear),
            names: effects.sportLeaguesOver.sportLeagueIds.map((id) => sportLeagueNames.get(id) ?? displayString('page.plans.leaguePlanASportsLeague')).join(', '),
            plan: label,
            limit: formatNumber(effects.sportLeaguesOver.limit, locale),
          })}
        </Notice>
      ) : null}
      {effects.hiddenFeatures.length ? (
        <FeatureList
          features={buildFeatureLines(effects.hiddenFeatures, featureGroups, false)}
          label={displayString('page.plans.leaguePlanHiddenOn', { plan: label })}
          labelAside={(
            <HelpTip className="-my-2" label={displayString('page.plans.leaguePlanAboutHiddenOn', { plan: label })} testId="league-plan-confirm-hidden-help">
              {displayString('page.plans.leaguePlanTheyComeBack')}
            </HelpTip>
          )}
          removed
          testId="league-plan-confirm-hidden"
        />
      ) : null}
    </div>
  );
}
