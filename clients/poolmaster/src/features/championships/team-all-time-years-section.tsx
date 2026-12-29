import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadAllTimeHistoryDto } from '@/lib/api';
import { buildLeagueTeamYearPath } from '@/features/leagues/league-routing';
import { SectionCard, SectionEmpty, SectionRow, SectionRows } from '@/features/shared/ui';
import { describeSquadYearLine } from './squad-year-view';

/** A line per year a team placed in, on its All time page (#4122), each opening that year's page. */
export function TeamAllTimeYearsSection({ leagueCode, squadId, years }: { leagueCode: string; squadId: string; years: SquadAllTimeHistoryDto['years']['placed'] }) {
  return (
    <SectionCard headingLevel={3} title={displayString('page.championships.allYearsAllYears')}>
      {years.length ? (
        <SectionRows testId="team-history-years">
          {years.map((row) => {
            const line = describeSquadYearLine(row);
            return (
              <SectionRow
                facts={line.detail}
                key={row.year}
                name={line.title}
                testId={`team-history-year-${row.year}`}
                to={buildLeagueTeamYearPath(leagueCode, row.year, squadId)}
              />
            );
          })}
        </SectionRows>
      ) : (
        <SectionEmpty testId="team-history-years-none">{displayString('page.championships.historyNoYears')}</SectionEmpty>
      )}
    </SectionCard>
  );
}
