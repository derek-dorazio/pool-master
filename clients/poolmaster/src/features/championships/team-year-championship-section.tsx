import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadYearHistoryDto } from '@/lib/api';
import { buildLeagueChampionshipsPath } from '@/features/leagues/league-routing';
import { MetricGrid, MetricTile, SectionBody, SectionCard, SectionEmpty, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { ChampionshipStandingsGrid } from './championship-standings-grid';
import { describeMovement } from './cup-view';
import { SQUAD_MEDAL_TILES, describeSquadChampionship } from './squad-year-view';
import { useChampionshipsRoute } from './use-championships-route';

/** A team's championship place in one year (#4122), with its medal counts and its finish matrix row, whose counts pick a place. */
export function TeamYearChampionshipSection({ championship, onPlace, place, squadId }: {
  championship: SquadYearHistoryDto['championship']['place'];
  onPlace: (place: number | null) => void;
  place: number | null;
  squadId: string;
}) {
  const { leagueCode, viewer, year } = useChampionshipsRoute();
  const { locale } = useDisplayPreferences();
  // A closed year has no movement to show.
  const movement = championship === null || championship.standing.movement === null ? null : describeMovement(championship.standing.movement);
  return (
    <SectionCard headingLevel={3} title={displayString('page.championships.yearChampionship')}>
      {championship === null ? (
        <SectionEmpty testId="team-year-championship-none">{displayString('page.championships.yearNoChampionship')}</SectionEmpty>
      ) : (
        <>
          <SectionRows>
            <SectionRow
              facts={<span data-testid="team-year-championship-standing">{describeSquadChampionship(championship, locale)}</span>}
              name={championship.name}
              testId="team-year-championship"
              to={buildLeagueChampionshipsPath(leagueCode, year)}
              value={movement === null ? undefined : <span aria-label={movement.description}>{movement.label}</span>}
            />
          </SectionRows>
          <SectionBody>
            <MetricGrid className="grid-cols-3 sm:grid-cols-6">
              {SQUAD_MEDAL_TILES.map((tile) => (
                <div data-testid={`team-year-tile-${tile.key}`} key={tile.key}>
                  <MetricTile label={tile.label()} value={tile.count(championship.standing)} />
                </div>
              ))}
            </MetricGrid>

            <ChampionshipStandingsGrid
              filter={{ squadId, place }}
              focusSquadId={viewer.mySquadId}
              onFilter={(next) => onPlace(next.place)}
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
