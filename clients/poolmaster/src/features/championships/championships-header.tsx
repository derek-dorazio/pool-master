import { PageHeader, YearPicker } from '@/features/shared/ui';

type SeasonPicker = {
  onChange: (year: number) => void;
  /** The years offered, newest first, as the calendar answers; the one being read may be absent. */
  years: number[];
  /** The years still open (#2021), marked Open. */
  openYears: readonly number[];
};

type ChampionshipsHeaderProps = {
  title: string;
  /** The season picker and the year it shows, on a year-based view. All years and a team's All time page, where a season means nothing, give none. */
  season?: SeasonPicker & { year: number };
};

/**
 * The one header over every Championships view (#1543): the title and, on a year-based view, the
 * season picker. The views themselves (Championship, Trophy case, Points race, Teams, All years)
 * are the navigation's second row, which the app shell draws (#4309).
 */
export function ChampionshipsHeader({ season, title }: ChampionshipsHeaderProps) {
  return (
    <PageHeader
      tabsEnd={season ? (
        <YearPicker onChange={season.onChange} openYears={season.openYears} testId="championships-year" value={season.year} years={season.years} />
      ) : undefined}
      testId="championships-header"
      title={title}
    />
  );
}
