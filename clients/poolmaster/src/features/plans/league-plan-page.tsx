import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router';
import { PlanCap, PlanFeatureGroup, type LeaguePlan } from '@poolmaster/shared/domain';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { updateLeaguePlan, type LeagueDto, type LeaguePlanUsageResponse, type PlanEntitlementsDto, type PlanFeatureGroupDto } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import { useAuth } from '@/features/auth/auth-context';
import { syncLeagueCaches } from '@/features/leagues/league-cache';
import { buildLeagueAdminPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { Notice, Button, Chip, ErrorState, FactList, formatCount, formatDateDisplay, formatNumber, HelpTip, LoadingState, PageHeader, SectionBody, SectionCard, SectionNote, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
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
        description="What the league can do. Members never see which plan it is on."
        title="Plan"
      />

      {/* Whether the gift still runs, and which plan it gives, are the API's answers (#2417). */}
      {giftPlan ? (
        <p className="text-sm text-muted-foreground" data-testid="league-plan-renews">
          {league.giftEndsAt
            ? `${enumLabel('LeaguePlan', giftPlan)} gifted for your preview period, until ${formatDateDisplay(league.giftEndsAt, displayPreferences)}.`
            : `Your ${enumLabel('LeaguePlan', giftPlan)} preview period has ended.`}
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
        <LoadingState body="Loading the plans..." />
      ) : plansQuery.isError || !plans ? (
        <ErrorState body="We couldn't load the plans." onRetry={() => void plansQuery.refetch()} />
      ) : (
        <>
          {chosen ? (
            <SectionCard headingLevel={3} padded testId="league-plan-confirm" title={`Move to ${enumLabel('LeaguePlan', chosen.plan)}?`}>
              <div className="space-y-4">
                <SectionNote tone="default">Plan changes are free for now, so this takes effect at once and costs nothing.</SectionNote>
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
                    We couldn&apos;t check what this plan would stop. A lower plan never removes anything.
                  </SectionNote>
                ) : null}
                {saveMutation.isError ? (
                  <Notice data-testid="league-plan-confirm-error" tone="danger">
                    {extractErrorMessage(saveMutation.error, { fallback: 'We could not change the plan.' })}
                  </Notice>
                ) : null}
                <div className="flex flex-wrap gap-3">
                  <Button
                    data-testid="league-plan-confirm-save"
                    disabled={saveMutation.isPending}
                    onClick={() => saveMutation.mutate(chosen.plan)}
                  >
                    {saveMutation.isPending ? 'Saving...' : `Move to ${enumLabel('LeaguePlan', chosen.plan)}`}
                  </Button>
                  <Button
                    data-testid="league-plan-confirm-cancel"
                    disabled={saveMutation.isPending}
                    onClick={() => setChoice(null)}
                    variant="secondary"
                  >
                    {`Keep ${enumLabel('LeaguePlan', current.plan)}`}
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
                return <Chip className="self-start" data-testid={`league-plan-card-${plan}-current`} tone="active">Your plan</Chip>;
              }
              // A plan not offered yet (Platinum) only a root admin may set.
              if (!isRootAdmin && plans.find((each) => each.plan === plan)?.commissionerSelectable === false) {
                return <Chip className="self-start" data-testid={`league-plan-card-${plan}-coming-soon`}>Coming soon</Chip>;
              }
              const isHigher = plans.findIndex((each) => each.plan === plan) > currentIndex;
              return (
                <Button
                  data-testid={`league-plan-card-${plan}-move`}
                  disabled={saveMutation.isPending}
                  onClick={() => choose(plan)}
                  variant={isHigher ? 'primary' : 'secondary'}
                >
                  {isHigher ? `Move up to ${enumLabel('LeaguePlan', plan)}` : `Move to ${enumLabel('LeaguePlan', plan)}`}
                </Button>
              );
            }}
          />

          <SectionCard bare help="Your plan is shaded. Where a plan's limit is below what your league uses now, it says so." testId="league-plan-compare" title="Compare plans">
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
        A lower plan stops new entries and sports leagues past its limits, but never removes
        anything already made. Features it does not include are hidden, not deleted, and come back
        on a higher plan.
      </p>
    </section>
  );
}

/** A cap's use against its limit: "2 of 3", or the count alone when the plan has no limit. */
function formatUse(used: number, limit: number | null, locale: string): string {
  return limit === null ? formatNumber(used, locale) : `${formatNumber(used, locale)} of ${formatNumber(limit, locale)}`;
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
    <SectionCard headingLevel={3} padded testId="league-plan-now" title="Your league now">
      <FactList
        facts={[
          { id: 'plan', label: 'Plan', testId: 'league-plan-now-plan', value: enumLabel('LeaguePlan', current.plan) },
          ...(usage
            ? [
                // One row per open championship year, as the API lists them (#2021).
                ...(usage.years.length
                  ? usage.years.map((year) => ({
                    id: `sport-leagues-${String(year.championshipYear)}`,
                    label: `Sports leagues in ${String(year.championshipYear)}`,
                    testId: `league-plan-now-sport-leagues-${String(year.championshipYear)}`,
                    value: formatUse(year.sportLeagueIds.length, current.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR], locale),
                    detail: year.sportLeagueIds.map((id) => sportLeagueNames.get(id) ?? 'A sports league').join(', '),
                  }))
                  : [{
                    id: 'sport-leagues',
                    label: 'Sports leagues a year',
                    testId: 'league-plan-now-sport-leagues',
                    value: formatUse(0, current.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR], locale),
                    detail: undefined,
                  }]),
                {
                  id: 'entries',
                  label: 'Biggest open contest',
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
        <ErrorState body="We couldn't load what the league uses now." onRetry={onRetry} size="plain" testId="league-plan-now-error" />
      ) : (
        <LoadingState body="Loading what the league uses..." size="plain" testId="league-plan-now-loading" />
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
            {`On ${label} ${effects.contestsOverEntries.length === 1 ? 'this contest keeps its entries' : 'these contests keep their entries'}, but ${effects.contestsOverEntries.length === 1 ? 'it takes' : 'each takes'} no new entries past ${formatNumber(effects.entriesLimit, locale)}.`}
          </Notice>
          <SectionCard headingLevel={4} testId="league-plan-confirm-contests" title={`Over ${formatNumber(effects.entriesLimit, locale)} entries`}>
            <SectionRows>
              {named.map((contest) => (
                <SectionRow
                  key={contest.contestId}
                  name={contest.name}
                  testId={`league-plan-confirm-contest-${contest.contestId}`}
                  value={formatCount(contest.entryCount, 'entry', locale, 'entries')}
                />
              ))}
            </SectionRows>
            {more > 0 ? (
              <SectionBody>
                <SectionNote testId="league-plan-confirm-contests-more">{`And ${more} more.`}</SectionNote>
              </SectionBody>
            ) : null}
          </SectionCard>
        </>
      ) : null}
      {effects.sportLeaguesOver ? (
        <Notice data-testid="league-plan-confirm-sport-leagues" tone="warning">
          {`${String(effects.sportLeaguesOver.championshipYear)}'s contests use ${formatCount(effects.sportLeaguesOver.sportLeagueIds.length, 'sports league', locale)}: ${effects.sportLeaguesOver.sportLeagueIds.map((id) => sportLeagueNames.get(id) ?? 'a sports league').join(', ')}. ${label} allows ${formatNumber(effects.sportLeaguesOver.limit, locale)} a year, so new contests in ${String(effects.sportLeaguesOver.championshipYear)} can use only these.`}
        </Notice>
      ) : null}
      {effects.hiddenFeatures.length ? (
        <FeatureList
          features={buildFeatureLines(effects.hiddenFeatures, featureGroups, false)}
          label={`Hidden on ${label}`}
          labelAside={(
            <HelpTip className="-my-2" label={`About features hidden on ${label}`} testId="league-plan-confirm-hidden-help">
              They come back as they were when you move up again.
            </HelpTip>
          )}
          removed
          testId="league-plan-confirm-hidden"
        />
      ) : null}
    </div>
  );
}
