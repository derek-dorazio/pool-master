import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { buildLeagueTeamYearPath } from '@/features/leagues/league-routing';
import type { SquadYearHistoryDto } from '@/lib/api';
import { MetricGrid, MetricTile, SectionBody, SectionCard, SectionEmpty, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { ChampionshipStandingsGrid } from './championship-standings-grid';
import type { ChampionshipYearView } from './championship-year-page';
import { describeMovement } from './cup-view';
import { SQUAD_MEDAL_TILES, describeSquadChampionship } from './squad-year-view';

/** A team's championship place in one year (#4122), with its medal counts and its finish matrix row, whose counts pick a place. */
export function TeamYearChampionshipSection({ championship, leagueCode, viewer, year }: ChampionshipYearView & {
  championship: SquadYearHistoryDto['championship']['place'];
}) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionCard headingLevel={3} title={displayString('page.championships.yearChampionship')}>
      {championship === null ? (
        <SectionEmpty testId="team-year-championship-none">{displayString('page.championships.yearNoChampionship')}</SectionEmpty>
      ) : (
        <>
          <SectionRows>
            <SectionRow
              facts={describeSquadChampionship(championship, locale)}
              name={championship.name}
              testId="team-year-championship"
              to={pathTo('championship', { leagueCode, year })}
              // A closed year has no movement to show.
              value={championship.standing.movement === null ? undefined : describeMovement(championship.standing.movement).label}
            />
          </SectionRows>
          <SectionBody>
            <MetricGrid columns={6} testId="team-year-tiles">
              {SQUAD_MEDAL_TILES.map((tile) => (
                <MetricTile key={tile.key} label={tile.label()} value={tile.count(championship.standing)} />
              ))}
            </MetricGrid>

            <ChampionshipStandingsGrid
              contestsPath={(squadId, place) => buildLeagueTeamYearPath(leagueCode, year, squadId, place)}
              focusSquadId={viewer.mySquadId}
              places={championship.standing.finishes.length}
              rows={[championship.standing]}
              searchable={false}
            />
          </SectionBody>
        </>
      )}
    </SectionCard>
  );
}
