import { displayString } from '@poolmaster/contract/display-strings';
import { PlanFeature } from '@poolmaster/contract';
import { useParams } from 'react-router';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { leagueContextQueryOptions, useLeagueContext } from '@/features/leagues/use-league-context';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { Page } from '@/features/shared/ui';
import { AllYearsSummarySections } from './all-years-summary-sections';
import { RecordBook } from './record-book';

/**
 * All years (#837, mockup C), the Championships' All years tab (#1543): every year at once, so it
 * has no year picker. The summary and the record book each show the locked note on a plan without
 * them (#948).
 */
export function AllYearsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { viewer } = useLeagueContext(leagueCode);
  return (
    <Page
      failed={displayString('page.championships.allYearsWeCouldnT')}
      header={() => ({ title: displayString('page.championships.allYearsAllYears') })}
      loading={displayString('page.championships.allYearsLoadingLeagueHistory')}
      reads={{ league: leagueContextQueryOptions(leagueCode) }}
      testId="all-years-page"
      wayBack={{ league: { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } } }}
    >
      {({ league: { league } }) => {
        const recordBook = hasPlanFeature(league, PlanFeature.RECORD_BOOK)
          ? <RecordBook leagueId={league.id} />
          : <PlanLockedNotice feature={PlanFeature.RECORD_BOOK} league={league} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />;
        return hasPlanFeature(league, PlanFeature.ALL_TIME_SUMMARY)
          ? <AllYearsSummarySections leagueCode={leagueCode} leagueId={league.id} recordBook={recordBook} />
          : (
            <>
              <PlanLockedNotice feature={PlanFeature.ALL_TIME_SUMMARY} league={league} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />
              {recordBook}
            </>
          );
      }}
    </Page>
  );
}
