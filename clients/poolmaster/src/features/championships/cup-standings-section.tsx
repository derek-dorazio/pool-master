import { cupWords, displayString } from '@poolmaster/contract/display-strings';
import { useCallback, useEffect, useMemo } from 'react';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { CupDto } from '@/lib/api';
import { isRefusal } from '@/lib/errors';
import { DateDisplay, FilterPicker, QueryState, SectionCard, SectionNote, useDisplayPreferences, useListView, type ListViews } from '@/features/shared/ui';
import { CupStandingsGrid } from './cup-standings-grid';
import { CupStatTiles } from './cup-stat-tiles';
import { describeCupCrowning, describeProjection } from './cup-view';
import { useCupProjectionQuery } from './use-cups-query';

type StandingsView = 'now' | 'ifEnded';

/** The standings as they are, or beside where each squad would stand if the live contests ended now. */
function standingsViews(): ListViews<StandingsView> {
  return {
    label: displayString('page.championships.pointsRaceStandingsShown'),
    param: 'view',
    choices: [
      { label: displayString('page.championships.pointsRaceStandingsNow'), testId: 'cup-standings-now', value: 'now' },
      { label: displayString('page.championships.cupStandingsIfItEnded'), testId: 'cup-projection-show', value: 'ifEnded' },
    ],
  };
}

/**
 * One cup's standings, under the picker that changes cup (a cup is a record from data, never a
 * tab). While a contest it counts is live, a switch shows the projected column, which is worked
 * out once each time it is chosen.
 */
export function CupStandingsSection({ choices, cup, leagueCode, mySquadId, onOutdated, year }: {
  /** The cups the picker offers. */
  choices: CupDto[];
  cup: CupDto;
  leagueCode: string;
  mySquadId: string | null;
  /** The live contest ended since the cups were read, and may have crowned this one: read them again. */
  onOutdated: () => void;
  year: number;
}) {
  const preferences = useDisplayPreferences();
  const views = standingsViews();
  const isAsked = useListView(views) === 'ifEnded' && cup.isProjectionOffered;
  const projectionQuery = useCupProjectionQuery(cup.leagueId, cup.id, isAsked);
  const { data, error } = projectionQuery;
  // A refusal or no live contest: the cup was read before its last one ended.
  const isOutdated = isAsked && (isRefusal(error) || data?.contests.length === 0);
  useEffect(() => {
    if (isOutdated) onOutdated();
    // Once for each answer that shows it, not for each render's new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOutdated, projectionQuery.dataUpdatedAt, projectionQuery.errorUpdatedAt]);
  // Once no counted contest is live, the standings hold what the projection guessed at.
  const projection = isAsked && data?.contests.length ? data : undefined;
  const projectedBySquad = useMemo(
    () => (projection ? new Map(projection.standings.map((row) => [row.squadId, row])) : undefined),
    [projection],
  );
  const squadPath = useCallback(
    (squadId: string) => pathTo('cupSquadPoints', { leagueCode, year, cupId: cup.id, squadId }),
    [leagueCode, cup.id, year],
  );
  const words = cupWords(cup);
  const crowning = describeCupCrowning(cup, preferences);

  return (
    <SectionCard
      // How to read the projected column while it is shown; else what the cup is.
      help={projection ? describeProjection(projection, preferences.locale) : words.help ?? words.description}
      padded
      title={cup.name}
      titleTestId="points-race-cup-title"
      trailing={(
        <FilterPicker
          label={displayString('page.championships.pointsRaceCup')}
          options={choices.map((choice) => ({
            isChosen: choice.id === cup.id,
            label: `${choice.sportLeagueName} ${cupWords(choice).name}`,
            to: pathTo('cupPointsRace', { leagueCode, year, cupId: choice.id }),
          }))}
          testId="cup-picker"
        />
      )}
      views={cup.isProjectionOffered ? views : undefined}
    >
      <SectionNote testId="points-race-summary">{crowning ? `${cup.sportLeagueName} · ${crowning}` : cup.sportLeagueName}</SectionNote>
      <CupStatTiles cup={cup} mySquadId={mySquadId} />
      {isAsked ? (
        <QueryState
          error={displayString('page.championships.pointsRaceWeCouldnT2')}
          query={projectionQuery}
          testId="cup-projection"
        >
          {(answer) => (
            <SectionNote testId="cup-projection-as-of">
              {displayString('page.championships.pointsRaceWorkedOut')} <DateDisplay tone="inherit" value={answer.asOf} />
            </SectionNote>
          )}
        </QueryState>
      ) : null}
      <CupStandingsGrid
        focusSquadId={mySquadId}
        projection={projectedBySquad}
        rows={cup.standings}
        showMovement={!cup.isOver}
        squadPath={squadPath}
      />
    </SectionCard>
  );
}
