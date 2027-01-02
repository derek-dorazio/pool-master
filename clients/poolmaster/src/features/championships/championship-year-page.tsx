import { displayString } from '@poolmaster/contract/display-strings';
import { PlanFeature } from '@poolmaster/contract';
import type { ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { ChampionshipCalendarResponse, LeagueDto } from '@/lib/api';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { leagueContextQueryOptions, useLeagueContext, type LeagueViewer } from '@/features/leagues/use-league-context';
import { PlanLockedNotice } from '@/features/plans/components';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { Page, yearPickerProps } from '@/features/shared/ui';
import { championshipsTitle, championshipYears, isChampionshipYearClosed, parseChampionshipYearParam } from './championship-year';
import { championshipCalendarQueryOptions } from './use-championship-query';

/** What a page of one championship year is about: the league, who is looking, and the year in the league's calendar. */
export type ChampionshipYearView = {
  calendar: ChampionshipCalendarResponse;
  league: LeagueDto;
  leagueCode: string;
  viewer: LeagueViewer;
  year: number;
};

/**
 * Every page of one championship year (#4272): a `Page` titled with the year, whose picker opens
 * the same page in another year the league has something in. Each year still open is marked Open
 * (#2021). A closed year on a plan without past years shows the locked note in place of the
 * sections (#948), and an address whose year is not a year opens the league's current one.
 */
export function ChampionshipYearPage({ children, testId, yearPath }: {
  /** The page's sections, once the league and its calendar are there. */
  children: (view: ChampionshipYearView) => ReactNode;
  testId: string;
  /** Where this page is for another year. */
  yearPath: (year: number) => string;
}) {
  const { leagueCode = '', year: yearParam } = useParams<{ leagueCode: string; year: string }>();
  const navigate = useNavigate();
  const { league: known, viewer } = useLeagueContext(leagueCode);
  const year = parseChampionshipYearParam(yearParam);
  if (year === null) return <Navigate replace to={pathTo('leagueChampionships', { leagueCode })} />;
  return (
    <Page
      failed={displayString('page.championships.championshipsLayoutWeCouldnT')}
      header={({ calendar }) => ({
        picker: yearPickerProps({ onChange: (next) => void navigate(yearPath(next)), testId: 'championships-year', value: year, years: championshipYears(calendar) }),
        title: championshipsTitle(year, isChampionshipYearClosed(calendar, year)),
      })}
      loading={displayString('page.championships.championshipsLayoutLoadingChampionships')}
      reads={{ league: leagueContextQueryOptions(leagueCode), calendar: championshipCalendarQueryOptions(known?.id ?? '') }}
      testId={testId}
      wayBack={{
        league: { back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } },
        calendar: { back: { label: displayString('page.contests.pendingBackToLeague'), to: pathTo('leagueHome', { leagueCode }) } },
      }}
    >
      {({ calendar, league: { league } }) => (isChampionshipYearClosed(calendar, year) && !hasPlanFeature(league, PlanFeature.PAST_YEARS)
        ? <PlanLockedNotice feature={PlanFeature.PAST_YEARS} league={league} leagueCode={leagueCode} managesLeague={viewer.managesLeague} />
        : children({ calendar, league, leagueCode, viewer, year }))}
    </Page>
  );
}
