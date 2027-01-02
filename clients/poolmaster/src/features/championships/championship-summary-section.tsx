import { displayString } from '@poolmaster/contract/display-strings';
import type { ChampionshipDto } from '@/lib/api';
import { formatCupPointsCount, SectionCard, SectionRow, SectionRows, useDisplayPreferences, WinnersBanner } from '@/features/shared/ui';
import { describeChampionshipStanding } from './championship-view';
import { describeYearClose } from './championship-year';
import type { ChampionshipYearView } from './championship-year-page';

/** The championship by name: its winners once the year is over, and while it runs who leads and what the year still waits on. */
export function ChampionshipSummarySection({ calendar, championship, viewer, year }: ChampionshipYearView & { championship: ChampionshipDto }) {
  const preferences = useDisplayPreferences();
  const { isOver, name, standings } = championship;
  const mine = standings.find(({ squadId }) => squadId === viewer.mySquadId);
  return (
    <>
      {isOver ? (
        <WinnersBanner
          kind="championship"
          rows={standings.map((row) => ({
            id: row.squadId,
            name: row.squadName,
            podiumPlace: row.podiumPlace,
            score: { kind: 'text', text: formatCupPointsCount(row.points, preferences.locale) },
          }))}
          testId="championship-winners"
          yourFinish={mine ? { entryCount: standings.length, rows: [mine] } : null}
        />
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
