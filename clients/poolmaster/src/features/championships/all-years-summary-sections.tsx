import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import { pathTo } from '@/features/app-shell/navigation/pages';
import {
  formatAndList,
  MetricGrid,
  MetricTile,
  QueryState,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
  Stack,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { describeHistoryChampions, describeHistoryCup, historyYearsOnShow, historyYearTitle } from './championship-view';
import { useHistorySummaryQuery } from './use-championship-query';

/**
 * What one read of the league's history shows: tiles for the most championships and cups won, then,
 * after the record book the page hands in, each year newest first with its champion and cup
 * champions ("2026 so far" while it runs). A year opens its Championship, a cup its Points race.
 */
export function AllYearsSummarySections({ leagueCode, leagueId, recordBook }: {
  leagueCode: string;
  leagueId: string;
  /** The record book, or its locked note. */
  recordBook: ReactNode;
}) {
  const { locale } = useDisplayPreferences();
  return (
    <QueryState
      error={displayString('page.championships.allYearsWeCouldnT')}
      loading={displayString('page.championships.allYearsLoadingLeagueHistory')}
      query={useHistorySummaryQuery(leagueId)}
      rows={3}
      size="tile"
      testId="all-years"
    >
      {(summary) => {
        const years = historyYearsOnShow(summary.years);
        return (
          <>
            <MetricGrid testId="all-years-tiles">
              {summary.tiles.map(({ count, squads, tile }) => (
                <MetricTile
                  helperText={squads.length ? formatAndList(squads.map((squad) => squad.squadName), locale) : displayString('page.championships.allYearsNobodyYet')}
                  key={tile}
                  label={enumLabel('SummaryTile', tile)}
                  value={count}
                />
              ))}
            </MetricGrid>

            {recordBook}

            {years.length ? (
              <Stack gap="section" testId="all-years-list">
                {years.map((year) => (
                  <SectionCard
                    footer={{ label: displayString('page.championships.yearChampionship'), testId: `all-years-year-link-${year.year}`, to: pathTo('championship', { leagueCode, year: year.year }) }}
                    key={year.year}
                    testId={`all-years-year-${year.year}`}
                    title={historyYearTitle(year)}
                    trailing={describeHistoryChampions(year, locale)}
                  >
                    {year.cups.length ? (
                      <SectionRows>
                        {year.cups.map((cup) => (
                          <SectionRow
                            facts={describeHistoryCup(cup, locale)}
                            key={cup.cupId}
                            name={cup.name}
                            testId={`all-years-cup-${cup.cupId}`}
                            to={pathTo('cupPointsRace', { leagueCode, year: year.year, cupId: cup.cupId })}
                          />
                        ))}
                      </SectionRows>
                    ) : (
                      <SectionEmpty>{displayString('page.championships.allYearsNoCupsThis')}</SectionEmpty>
                    )}
                  </SectionCard>
                ))}
              </Stack>
            ) : (
              <SectionCard help={displayString('page.championships.allYearsEachYearS')} title={displayString('page.championships.allYearsEveryYear')}>
                <SectionEmpty testId="all-years-empty">{displayString('page.championships.allYearsNothingHasCounted')}</SectionEmpty>
              </SectionCard>
            )}
          </>
        );
      }}
    </QueryState>
  );
}
