import { useState } from 'react';
import { Navigate, useParams } from 'react-router';
import { PlanCap, PlanFeatureGroup, type LeaguePlan } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { updateLeaguePlanMutation, type LeagueContextResponse, type LeagueDto, type LeaguePlanUsageResponse, type PlanChangeDto, type PlanEntitlementsDto, type PlanFeatureGroupDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import { leagueReads } from '@/features/leagues/league-cache';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { useAuth } from '@/features/auth/auth-context';
import { LeaguePaymentsSection } from '@/features/billing/components';
import { Notice, Button, ErrorState, FactList, formatDateDisplay, formatNumber, LoadingState, PageHeader, refusalOf, SectionBody, SectionCard, SectionNote, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { FeatureList, PlanCards, planFeatureLines, PlanComparisonTable, type PlanCardAction } from './components';
import { ExtendLeagueGift } from './extend-league-gift';
import { leaguePlanUsageReads, useLeaguePlanUsageQuery } from './use-league-plan-usage-query';
import { useLeaguePlansQuery } from './use-league-plans-query';
import { customerLeagueReads } from '@/features/root-admin/use-customers-query';

/** How many open contests a warning names before "and N more" (#972): layout only. */
const NAMED_CONTEST_LIMIT = 3;

const movePlanWrite = apiWrite(updateLeaguePlanMutation, {
  // The usage read says what each move from the plan the league is on would do, so a move makes
  // it stale too. Root admin's league list shows each league's plan.
  invalidates: (answer) => [...leagueReads(answer.league), ...leaguePlanUsageReads(answer.league.id), ...customerLeagueReads()],
  saved: (answer) => ({ title: displayString('page.plans.leaguePlanMoved', { name: answer.league.name, plan: enumLabel('LeaguePlan', answer.league.planEntitlements.plan) }), tone: 'success' }),
  log: { feature: 'league-plan-page', action: 'league.plan.move' },
});

/**
 * The league's Plan page (#972): what the league is on and uses now, every plan's card with a
 * button to move there, and the comparison. Commissioners and root admins only; members never
 * see a plan named. Moving confirms inline first, naming what a lower plan would stop and hide.
 * An inactive league's page opens too, for its payments and its gift, with the move held.
 */
export function LeaguePlanPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { changeRefusal, league } = useLeagueContext(leagueCode);
  // The guard above this page has already loaded the league context.
  return league ? <LeaguePlanView changeRefusal={changeRefusal} key={league.id} league={league} /> : null;
}

/** The old Choose a plan path (#945) now opens the Plan page. */
export function LeaguePlanEditRedirect() {
  return <Navigate replace to=".." relative="path" />;
}

function LeaguePlanView({ changeRefusal, league }: { changeRefusal: LeagueContextResponse['changeRefusal']; league: LeagueDto }) {
  const { isRootAdmin } = useAuth();
  const leagueRefusal = refusalOf('LeagueChangeRefusal', changeRefusal);
  const displayPreferences = useDisplayPreferences();
  const plansQuery = useLeaguePlansQuery();
  const usageQuery = useLeaguePlanUsageQuery(league.id);
  const sportLeaguesQuery = useSportLeaguesQuery();
  const [choice, setChoice] = useState<LeaguePlan | null>(null);
  const current = league.planEntitlements;

  const save = useWrite(movePlanWrite);
  const moveTo = async (plan: LeaguePlan) => {
    const outcome = await save.run({ path: { id: league.id }, body: { plan } });
    if (outcome.saved) setChoice(null);
  };

  const plans = plansQuery.data?.plans;
  const giftPlan = plansQuery.data?.previewPlan;
  const featureGroups = plansQuery.data?.featureGroups ?? [];
  // What each move would do, and whether this viewer may make it, are the API's answers (#3134).
  const planChanges = usageQuery.data?.planChanges ?? [];
  const chosen = planChanges.find((change) => change.plan === choice) ?? null;
  const sportLeagueNames = new Map((sportLeaguesQuery.data ?? []).map((sportLeague) => [sportLeague.id, sportLeague.name]));

  const choose = (plan: LeaguePlan) => {
    save.reset();
    setChoice(plan);
  };

  /** What one plan's card offers: a mark on the league's own plan or one not offered yet, else the move. */
  const actionFor = (plan: LeaguePlan): PlanCardAction | null => {
    if (plan === current.plan) {
      return { kind: 'mark', words: displayString('page.plans.leaguePlanYourPlan'), isCurrent: true, testId: `league-plan-card-${plan}-current` };
    }
    const change = planChanges.find((each) => each.plan === plan);
    // Until the league's usage loads, no move is offered: what it would do is not known yet.
    if (!change) {
      return null;
    }
    // A plan not offered yet (Platinum) only a root admin may set; the API says which.
    if (!change.selectable) {
      return { kind: 'mark', words: displayString('page.plans.leaguePlanComingSoon'), testId: `league-plan-card-${plan}-coming-soon` };
    }
    return {
      kind: 'opens',
      label: change.isUpgrade ? displayString('page.plans.leaguePlanMoveUpTo', { plan: enumLabel('LeaguePlan', plan) }) : displayString('page.plans.leaguePlanMoveTo', { plan: enumLabel('LeaguePlan', plan) }),
      opens: () => choose(plan),
      isMain: change.isUpgrade,
      isHeld: save.isPending,
      testId: `league-plan-card-${plan}-move`,
    };
  };

  return (
    <section className="space-y-8" data-testid="league-plan-page">
      <PageHeader
        description={displayString('page.plans.leaguePlanWhatTheLeague')}
        title={displayString('page.plans.leaguePlanPlan')}
      />

      {leagueRefusal ? <Notice data-testid="league-plan-inactive" tone="warning">{leagueRefusal.words}</Notice> : null}

      {/* Whether the gift still runs, and which plan it gives, are the API's answers (#2417). */}
      {giftPlan ? (
        <p className="text-sm text-muted-foreground" data-testid="league-plan-renews">
          {league.giftEndsAt
            ? displayString('page.plans.leaguePlanGiftedUntil', { plan: enumLabel('LeaguePlan', giftPlan), date: formatDateDisplay(league.giftEndsAt, displayPreferences) })
            : displayString('page.plans.leaguePlanGiftEnded', { plan: enumLabel('LeaguePlan', giftPlan) })}
        </p>
      ) : null}

      {isRootAdmin ? <ExtendLeagueGift league={league} /> : null}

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
                <PlanChangeWarnings
                  change={chosen}
                  featureGroups={featureGroups}
                  sportLeagueNames={sportLeagueNames}
                />
                {save.error !== null ? (
                  <Notice data-testid="league-plan-confirm-error" tone="danger">
                    {extractErrorMessage(save.error, { fallback: displayString('page.plans.leaguePlanWeCouldNot') })}
                  </Notice>
                ) : null}
                <div className="flex flex-wrap gap-3">
                  <Button
                    data-testid="league-plan-confirm-save"
                    disabled={save.isPending}
                    onClick={() => void moveTo(chosen.plan)}
                    refusal={leagueRefusal}
                  >
                    {save.isPending ? displayString('page.plans.leaguePlanSaving') : displayString('page.plans.leaguePlanMoveTo', { plan: enumLabel('LeaguePlan', chosen.plan) })}
                  </Button>
                  <Button
                    data-testid="league-plan-confirm-cancel"
                    disabled={save.isPending}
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
            cards={plans.map((compared) => ({ plan: compared, action: actionFor(compared.plan) }))}
            featureGroups={featureGroups}
          />

          <SectionCard bare help={displayString('page.plans.leaguePlanYourPlanIs')} testId="league-plan-compare" title={displayString('page.plans.leaguePlanComparePlans')}>
            <PlanComparisonTable
              featureGroups={featureGroups}
              highlightedPlan={current.plan}
              initiallyFolded={[PlanFeatureGroup.EMAILS]}
              plans={plans}
              usage={usageQuery.data}
            />
          </SectionCard>
        </>
      )}

      <p className="text-xs text-muted-foreground" data-testid="league-plan-lower-note">
        {displayString('page.plans.leaguePlanALowerPlan')}
      </p>

      <LeaguePaymentsSection leagueCode={league.leagueCode} leagueId={league.id} />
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
  const fullest = usage?.fullestOpenContest ?? null;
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
                    ? displayString('page.plans.leaguePlanBiggestContestEntries', { count: current.caps[PlanCap.ENTRIES_PER_CONTEST] ?? fullest.entryCount, use: formatUse(fullest.entryCount, current.caps[PlanCap.ENTRIES_PER_CONTEST], locale) })
                    : displayString('page.plans.leaguePlanNoContestTakingEntries'),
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
  change: effects,
  featureGroups,
  sportLeagueNames,
}: {
  change: PlanChangeDto;
  featureGroups: readonly PlanFeatureGroupDto[];
  sportLeagueNames: ReadonlyMap<string, string>;
}) {
  const { locale } = useDisplayPreferences();
  const label = enumLabel('LeaguePlan', effects.plan);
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
          features={planFeatureLines(effects.hiddenFeatures, featureGroups, false)}
          label={displayString('page.plans.leaguePlanLockedOn', { plan: label })}
          labelHelp={{ about: displayString('page.plans.leaguePlanAboutLockedOn', { plan: label }), text: displayString('page.plans.leaguePlanTheyComeBack') }}
          removed
          testId="league-plan-confirm-locked"
        />
      ) : null}
    </div>
  );
}
