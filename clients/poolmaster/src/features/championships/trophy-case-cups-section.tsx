import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { formatCupPointsCount, SectionCard, SectionRow, SectionRows, useDisplayPreferences, WinnersBanner } from '@/features/shared/ui';
import type { ChampionshipYearView } from './championship-year-page';
import { cupLeaders, cupsOnShow, describeCupCrowning, describeCupStanding, recentlyCrownedCups } from './cup-view';
import { seasonCupsQueryOptions, useSeasonCupsQuery } from './use-cups-query';

/**
 * The year's cups: a row per cup on show, with its leader or champion, the viewer's place and when
 * it crowns. A cup crowned in the last few days has its winners above (#2036); cups crown on their
 * own, so this is how the league hears of it. A cup nobody won on points announces nothing.
 */
export function TrophyCaseCupsSection({ league, leagueCode, viewer, year }: ChampionshipYearView) {
  const preferences = useDisplayPreferences();
  // The card below reads the same cups and draws their loading and failed lines.
  const crowned = recentlyCrownedCups(useSeasonCupsQuery(league.id, year).data ?? []).filter((cup) => cupLeaders(cup).length);
  return (
    <>
      {crowned.map((cup) => {
        const mine = cup.standings.find(({ squadId }) => squadId === viewer.mySquadId);
        return (
          <SectionCard bare key={cup.id} testId={`crowned-cup-${cup.id}`} title={cup.name}>
            <WinnersBanner
              kind="cup"
              rows={cup.standings.map((row) => ({
                id: row.squadId,
                name: row.squadName,
                podiumPlace: row.podiumPlace,
                score: { kind: 'text', text: formatCupPointsCount(row.points, preferences.locale) },
              }))}
              testId={`crowned-cup-winners-${cup.id}`}
              yourFinish={mine ? { entryCount: cup.standings.length, rows: [mine] } : null}
            />
          </SectionCard>
        );
      })}
      <SectionCard
        empty={{ when: (cups) => !cupsOnShow(cups).length, words: displayString('word.noCupsYet') }}
        failed={displayString('page.championships.pointsRaceWeCouldnT')}
        help={displayString('word.cupsHelp')}
        loading={displayString('page.championships.trophyCaseLoadingCups')}
        reads={seasonCupsQueryOptions(league.id, year)}
        testId="trophy-case"
        title={displayString('page.championships.trophyCaseYearCups', { year })}
      >
        {(cups) => (
          <SectionRows>
            {cupsOnShow(cups).map((cup) => (
              <SectionRow
                facts={describeCupStanding(cup, { squadId: viewer.mySquadId, isViewer: true }, preferences.locale)}
                key={cup.id}
                name={cup.name}
                note={describeCupCrowning(cup, preferences) ?? undefined}
                testId={`cup-card-${cup.id}`}
                to={pathTo('cupPointsRace', { leagueCode, year, cupId: cup.id })}
              />
            ))}
          </SectionRows>
        )}
      </SectionCard>
    </>
  );
}
