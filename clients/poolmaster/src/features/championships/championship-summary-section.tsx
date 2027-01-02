import { displayString } from '@poolmaster/contract/display-strings';
import type { ChampionshipDto } from '@/lib/api';
import { SectionCard, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { describeChampionshipStanding } from './championship-view';
import { describeYearClose } from './championship-year';
import type { ChampionshipYearView } from './championship-year-page';
import { StandingsWinners } from './standings-winners';

/** The championship by name: its winners once the year is over, and while it runs who leads and what the year still waits on. */
export function ChampionshipSummarySection({ calendar, championship, viewer, year }: ChampionshipYearView & { championship: ChampionshipDto }) {
  const preferences = useDisplayPreferences();
  const { isOver, name, standings } = championship;
  return (
    <>
      {isOver ? (
        <StandingsWinners kind="championship" mySquadId={viewer.mySquadId} standings={standings} testId="championship-winners" />
      ) : null}
      <SectionCard title={displayString('page.pageNames.championship')}>
        <SectionRows>
          <SectionRow
            facts={describeChampionshipStanding(championship, preferences.locale)}
            name={name}
            note={describeYearClose(calendar, year, preferences) ?? undefined}
            testId="championship-summary"
          />
        </SectionRows>
      </SectionCard>
    </>
  );
}
