import { displayString } from '@poolmaster/contract/display-strings';
import { useMemo, useState } from 'react';
import type { SquadDto } from '@/lib/api';
import { buildLeagueChampionshipsPath, buildLeagueCupSquadPath } from '@/features/leagues/league-routing';
import { Button, ErrorState, LoadingState, MetricGrid, MetricTile, SectionBody, SectionCard, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { ChampionshipContestList } from './championship-contest-list';
import { ChampionshipStandingsGrid } from './championship-standings-grid';
import { describeContestResultFilter, type ContestResultFilter } from './championship-view';
import { describeMovement } from './cup-view';
import { SQUAD_MEDAL_TILES, describeSquadChampionship, describeSquadCup } from './squad-year-view';
import { useSquadCountedContestsQuery, useSquadYearQuery } from './use-championship-query';

/**
 * One year of a squad on its squad page (#872, mockup E): its cut of the Championships views, read
 * from the same rows the league pages show. Its championship place, its own medal counts, its
 * finish matrix row (a count narrows its contests), its place in each cup on show, and the
 * counted contests it placed in, each opening its final leaderboard.
 */
export function SquadYearSection({
  leagueCode,
  leagueId,
  mySquadId,
  squad,
  year,
}: {
  leagueCode: string;
  leagueId: string;
  /** The viewer's own squad, marked You; null when they have none. */
  mySquadId: string | null;
  squad: Pick<SquadDto, 'id' | 'name'>;
  year: number;
}) {
  const { locale } = useDisplayPreferences();
  const squadYearQuery = useSquadYearQuery(leagueId, squad.id, year);
  const [place, setPlace] = useState<number | null>(null);
  const filter = useMemo<ContestResultFilter>(() => ({ squadId: squad.id, place }), [squad.id, place]);
  const contestsQuery = useSquadCountedContestsQuery(leagueId, year, squad.id, place);
  const championship = squadYearQuery.data?.championship ?? null;
  const cups = squadYearQuery.data?.cups ?? [];
  const isOver = squadYearQuery.data?.isOver ?? false;

  return (
    <div className="space-y-4" data-testid="squad-year">
      {squadYearQuery.isError ? (
        <ErrorState body={displayString('page.championships.yearWeCouldnT')} onRetry={() => void squadYearQuery.refetch()} testId="squad-year-error" />
      ) : !squadYearQuery.data ? (
        <LoadingState body={displayString('page.championships.historyLoadingThisTeam')} />
      ) : (
        <>
          {championship ? (
            <SectionCard headingLevel={3} title={displayString('page.championships.yearChampionship')}>
              <SectionRows>
                <SectionRow
                  facts={<span data-testid="squad-year-championship-standing">{describeSquadChampionship(championship, locale)}</span>}
                  name={championship.name}
                  testId="squad-year-championship"
                  to={buildLeagueChampionshipsPath(leagueCode, year)}
                  value={<span aria-label={describeMovement(championship.standing.movement).description}>{describeMovement(championship.standing.movement).label}</span>}
                />
              </SectionRows>
              <SectionBody>
                <MetricGrid className="grid-cols-3 sm:grid-cols-6">
                  {SQUAD_MEDAL_TILES.map((tile) => (
                    <div data-testid={`squad-year-tile-${tile.key}`} key={tile.key}>
                      <MetricTile label={tile.label()} value={tile.count(championship.standing)} />
                    </div>
                  ))}
                </MetricGrid>

                <ChampionshipStandingsGrid
                  filter={filter}
                  focusSquadId={mySquadId}
                  onFilter={(next) => setPlace(next.place)}
                  // The API sends one count per place of the finish matrix.
                  places={championship.standing.finishes.length}
                  rows={[championship.standing]}
                  searchable={false}
                />
              </SectionBody>
            </SectionCard>
          ) : null}

          {cups.length ? (
            <SectionCard headingLevel={3} title={displayString('page.championships.yearCups')}>
              <SectionRows testId="squad-year-cups">
                {cups.map((cup) => (
                  <SectionRow
                    facts={cup.standing.movement === null ? describeSquadCup(cup, locale) : `${describeSquadCup(cup, locale)} · ${describeMovement(cup.standing.movement).label}`}
                    key={cup.cupId}
                    name={cup.name}
                    testId={`squad-year-cup-${cup.cupId}`}
                    to={buildLeagueCupSquadPath(leagueCode, year, cup.cupId, squad.id)}
                  />
                ))}
              </SectionRows>
            </SectionCard>
          ) : null}
        </>
      )}

      <SectionCard
        headingLevel={3}
        title={describeContestResultFilter(filter, squad.name, year)}
        titleTestId="squad-year-contests-heading"
        trailing={place === null ? null : (
          <Button data-testid="squad-year-contests-clear" onClick={() => setPlace(null)} size="sm" type="button" variant="subtle">
            {displayString('page.championships.yearShowEveryContest')}
          </Button>
        )}
      >
        {contestsQuery.isError ? (
          <ErrorState body={displayString('page.championships.yearWeCouldnT2')} onRetry={() => void contestsQuery.refetch()} size="inline" testId="squad-year-contests-error" />
        ) : !contestsQuery.data ? (
          <LoadingState rows={3} body={displayString('page.championships.yearLoadingThisTeam')} size="inline" />
        ) : (
          <ChampionshipContestList
            contests={contestsQuery.data}
            emptyBody={isOver ? displayString('page.championships.yearNotPlaced', { team: squad.name, year }) : displayString('page.championships.yearNotPlacedYet', { team: squad.name, year })}
            leagueCode={leagueCode}
            testIdPrefix="squad-year-contest"
          />
        )}
      </SectionCard>
    </div>
  );
}
