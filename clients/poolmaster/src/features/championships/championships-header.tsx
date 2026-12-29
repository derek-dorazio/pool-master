import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueChampionshipsPath, buildLeagueHistoryPath } from '@/features/leagues/league-routing';
import { PageHeader, PageTabs, YearPicker } from '@/features/shared/ui';
import { type ChampionshipsYearTab, championshipsYearTabPaths } from './championship-year';

type SeasonPicker = {
  onChange: (year: number) => void;
  /** The years offered, newest first, as the calendar answers; the one being read may be absent. */
  years: number[];
  /** The years still open (#2021), marked Open. */
  openYears: readonly number[];
};

type ChampionshipsHeaderProps = {
  leagueCode: string;
  title: string;
} & (
  /** A year-based tab, with the season picker alone at the tab row's right end. */
  | { tab: ChampionshipsYearTab; year: number; season: SeasonPicker }
  /**
   * All years and a team's All time page (#4122), where a season means nothing: no picker, and the
   * other tabs open the league's current championship year from the API (#2021); before it is
   * known, Championships opens it.
   */
  | { tab: 'allYears' | 'teams'; currentYear: number | null; year?: never; season?: never }
);

/**
 * The one header over every Championships view (#1543): the title, then Championship, Trophy
 * case, Points race, Teams and All years as `PageTabs` (rules/ux-rules.md §12 rule 3). All years keeps
 * its own address, so each tab is a link.
 */
export function ChampionshipsHeader(props: ChampionshipsHeaderProps) {
  const { leagueCode, tab, title } = props;
  const year = props.season === undefined ? props.currentYear : props.year;
  const championships = buildLeagueChampionshipsPath(leagueCode);
  const paths = year === null ? { championship: championships, trophies: championships, race: championships, teams: championships } : championshipsYearTabPaths(leagueCode, year);
  const items = [
    { label: displayString('page.championships.yearChampionship'), testId: 'championships-tab-championship', to: paths.championship, isActive: tab === 'championship' },
    { label: displayString('page.championships.historyTrophyCase'), testId: 'championships-tab-trophies', to: paths.trophies, isActive: tab === 'trophies' },
    { label: displayString('page.championships.championshipsHeaderPointsRace'), testId: 'championships-tab-race', to: paths.race, isActive: tab === 'race' },
    { label: displayString('page.championships.teamHistoryTab'), testId: 'championships-tab-teams', to: paths.teams, isActive: tab === 'teams' },
    { label: displayString('page.championships.allYearsAllYears'), testId: 'championships-tab-all-years', to: buildLeagueHistoryPath(leagueCode), isActive: tab === 'allYears' },
  ];

  return (
    <PageHeader
      tabs={<PageTabs aria-label={displayString('page.championships.championshipsHeaderChampionshipViews')} items={items} variant="link" />}
      tabsEnd={props.season ? (
        <YearPicker onChange={props.season.onChange} openYears={props.season.openYears} testId="championships-year" value={props.year} years={props.season.years} />
      ) : undefined}
      testId="championships-header"
      title={title}
    />
  );
}
