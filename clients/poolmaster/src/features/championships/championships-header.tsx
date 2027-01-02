import { PageHeader, YearPicker, type YearPickerYear } from '@/features/shared/ui';

type SeasonPicker = {
  onChange: (year: number) => void;
  /** The year being read. */
  year: number;
  /** The years offered, newest first, as the calendar answers, each open one marked Open (#2021); the one being read may be absent. */
  years: YearPickerYear[];
};

type ChampionshipsHeaderProps = {
  title: string;
  season: SeasonPicker;
};

/**
 * The header of the pages still on `ChampionshipsLayout` (#1543): the title and the season picker. The views themselves (Championship, Trophy case, Points race, Teams, All years)
 * are the navigation's second row, which the app shell draws (#4309).
 */
export function ChampionshipsHeader({ season, title }: ChampionshipsHeaderProps) {
  return (
    <PageHeader
      tabsEnd={<YearPicker onChange={season.onChange} testId="championships-year" value={season.year} years={season.years} />}
      testId="championships-header"
      title={title}
    />
  );
}
