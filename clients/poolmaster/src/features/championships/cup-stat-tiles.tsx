import { CupContestCount } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { CupDto, CupNextContestDto } from '@/lib/api';
import { MetricGrid, MetricTile, formatAndList, formatCupPoints, formatDateDisplay, formatPlace, useDisplayPreferences, type DisplayPreferences } from '@/features/shared/ui';
import { cupLeaders, isLeading } from './cup-view';

/** When the next contest to count is played, in words. */
function describeNext(next: CupNextContestDto, preferences: DisplayPreferences): string | undefined {
  switch (next.count) {
    case CupContestCount.LIVE:
      return displayString('page.championships.pointsRaceLiveNow');
    case CupContestCount.OPEN:
      return displayString('page.championships.raceStarts', { when: formatDateDisplay(next.firstEventStartsAt, preferences) });
    // The API names neither of these as next.
    case CupContestCount.COUNTED:
    case CupContestCount.NO_RESULT:
      return undefined;
  }
}

/** Leader or champion, the viewer's place, and while the cup's season runs the contest that counts next. */
export function CupStatTiles({ cup, mySquadId }: { cup: CupDto; mySquadId: string | null }) {
  const preferences = useDisplayPreferences();
  const leaders = cupLeaders(cup);
  const leaderPoints = leaders[0]?.points ?? 0;
  const mine = cup.standings.find((row) => row.squadId === mySquadId);
  const next = cup.nextContestToCount;
  const leaderLabel = cup.crownedAt
    ? (leaders.length > 1 ? displayString('page.championships.championshipChampions') : displayString('page.championships.championshipChampion'))
    : cup.isOver ? displayString('page.championships.pointsRaceFinished1st') : displayString('page.championships.pointsRaceLeader');

  return (
    <MetricGrid>
      <MetricTile
        helperText={leaders.length ? displayString('page.championships.cupPoints', { points: formatCupPoints(leaderPoints, preferences.locale) }) : undefined}
        label={leaderLabel}
        value={leaders.length ? formatAndList(leaders.map((row) => row.squadName), preferences.locale) : displayString('page.championships.allYearsNobodyYet')}
      />
      {mine ? (
        <MetricTile
          helperText={!leaders.length
            ? undefined
            : isLeading(mine)
              ? (cup.isOver ? undefined : displayString('page.championships.pointsRaceInTheLead'))
              : displayString('page.championships.raceBehind', { points: formatCupPoints(leaderPoints - mine.points, preferences.locale) })}
          label={displayString('page.championships.pointsRaceYou')}
          value={formatPlace(mine)}
        />
      ) : null}
      {cup.isOver ? null : (
        <MetricTile
          helperText={next ? describeNext(next, preferences) : undefined}
          label={displayString('page.championships.pointsRaceNextToCount')}
          value={next?.name ?? displayString('page.championships.raceEveryFinal')}
        />
      )}
    </MetricGrid>
  );
}
