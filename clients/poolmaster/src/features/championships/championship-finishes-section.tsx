import { displayString } from '@poolmaster/contract/display-strings';
import type { ChampionshipDto } from '@/lib/api';
import { SectionCard, Text } from '@/features/shared/ui';
import { ChampionshipStandingsGrid } from './championship-standings-grid';
import { championshipContestsPath } from './championship-view';
import type { ChampionshipYearView } from './championship-year-page';
import { useLeagueProfileNames } from './use-championship-query';

/** The finish matrix: every team's place, points and finishes, whose counts narrow the year's contests below. */
export function ChampionshipFinishesSection({ championship, league, leagueCode, viewer, year }: ChampionshipYearView & { championship: ChampionshipDto }) {
  // The league's profiles score the year while it is open; a year that is over keeps its own.
  const profiles = useLeagueProfileNames(championship.isOver ? null : league, year);
  const scoredBy = championship.isOver
    ? displayString('page.championships.championshipThisYearIs')
    : displayString('page.championships.championshipProfiles', { points: profiles.points ?? '…', counted: profiles.championship ?? '…' });
  return (
    <SectionCard
      bare
      help={`${scoredBy} ${displayString('page.championships.championshipEveryCountsSame')}`}
      title={displayString('page.championships.championshipFinishesIn', { year })}
      trailing={(
        <Text data-testid="championship-progress" tone="muted" variant="caption">
          {displayString('page.championships.championshipFinal', { count: championship.contestsCounted })}
        </Text>
      )}
    >
      <ChampionshipStandingsGrid
        contestsPath={(squadId, place) => championshipContestsPath({ leagueCode, year }, { squadId, place })}
        focusSquadId={viewer.mySquadId}
        places={championship.matrixPlaces}
        rows={championship.standings}
      />
    </SectionCard>
  );
}
