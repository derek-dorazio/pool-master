import { PlanCap } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { FactList, formatNumber, SectionCard, useDisplayPreferences, type Fact } from '@/features/shared/ui';
import { getLeaguePlanUsageOptions, listSportLeaguesOptions, type LeagueDto, type LeaguePlanUsageResponse, type PlanEntitlementsDto, type SportLeagueDto } from '@/lib/api';

/** A cap's use against its limit: "2 of 3", or the count alone when the plan has no limit. */
function formatUse(used: number, limit: number | null, locale: string): string {
  return limit === null ? formatNumber(used, locale) : displayString('page.shared.countOf', { n: formatNumber(used, locale), total: formatNumber(limit, locale) });
}

/** One row per open championship year, as the API lists them (#2021), its sports leagues by name; one row at nothing used when there is none. */
function sportLeagueFacts({ years }: LeaguePlanUsageResponse, limit: number | null, sportLeagues: readonly SportLeagueDto[], locale: string): readonly Fact[] {
  const names = new Map(sportLeagues.map(({ id, name }) => [id, name]));
  if (years.length === 0) {
    return [{ id: 'sport-leagues', label: displayString('page.plans.leaguePlanSportsLeaguesA'), testId: 'league-plan-now-sport-leagues', value: formatUse(0, limit, locale) }];
  }
  return years.map(({ championshipYear, sportLeagueIds }) => ({
    id: `sport-leagues-${String(championshipYear)}`,
    label: displayString('page.plans.leaguePlanSportLeaguesIn', { year: String(championshipYear) }),
    testId: `league-plan-now-sport-leagues-${String(championshipYear)}`,
    value: formatUse(sportLeagueIds.length, limit, locale),
    detail: sportLeagueIds.map((id) => names.get(id) ?? displayString('page.plans.leaguePlanASportsLeague2')).join(', '),
  }));
}

/** The open contest with the most entries, as the API names it. */
function biggestContestFact({ fullestOpenContest }: LeaguePlanUsageResponse, { caps }: PlanEntitlementsDto, locale: string): Fact {
  const line = { id: 'entries', label: displayString('page.plans.leaguePlanBiggestOpenContest'), testId: 'league-plan-now-entries' };
  if (fullestOpenContest === null) return { ...line, value: displayString('page.plans.leaguePlanNoContestTakingEntries') };
  const { entryCount, name } = fullestOpenContest;
  const limit = caps[PlanCap.ENTRIES_PER_CONTEST];
  return { ...line, value: displayString('page.plans.leaguePlanBiggestContestEntries', { count: limit ?? entryCount, use: formatUse(entryCount, limit, locale) }), detail: name };
}

/** Your league now: the league's plan, and what it uses of the plan's limits. */
export function LeaguePlanNowSection({ league: { id, planEntitlements } }: { league: LeagueDto }) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionCard
      failed={displayString('page.plans.leaguePlanWeCouldnT3')}
      headingLevel={3}
      loading={displayString('page.plans.leaguePlanLoadingWhatThe')}
      padded
      reads={{ usage: getLeaguePlanUsageOptions({ path: { id } }), sportLeagueList: listSportLeaguesOptions() }}
      testId="league-plan-now"
      title={displayString('page.plans.leaguePlanYourLeagueNow')}
    >
      {({ sportLeagueList: { sportLeagues }, usage }) => (
        <FactList
          facts={[
            { id: 'plan', label: displayString('page.plans.leaguePlanPlan'), testId: 'league-plan-now-plan', value: enumLabel('LeaguePlan', planEntitlements.plan) },
            ...sportLeagueFacts(usage, planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR], sportLeagues, locale),
            biggestContestFact(usage, planEntitlements, locale),
          ]}
          layout="columns"
        />
      )}
    </SectionCard>
  );
}
