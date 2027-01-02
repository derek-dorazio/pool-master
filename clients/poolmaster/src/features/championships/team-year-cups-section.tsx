import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { SquadYearHistoryDto } from '@/lib/api';
import { SectionCard, SectionEmpty, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import type { ChampionshipYearView } from './championship-year-page';
import { describeMovement } from './cup-view';
import { describeSquadCup } from './squad-year-view';

/** A team's place in each cup on show in one year (#4122), each opening its points in that cup. */
export function TeamYearCupsSection({ cups, leagueCode, squadId, year }: ChampionshipYearView & {
  cups: SquadYearHistoryDto['cups']['places'];
  squadId: string;
}) {
  const { locale } = useDisplayPreferences();
  return (
    <SectionCard headingLevel={3} title={displayString('page.championships.yearCups')}>
      {cups.length ? (
        <SectionRows testId="team-year-cups">
          {cups.map((cup) => (
            <SectionRow
              facts={cup.standing.movement === null ? describeSquadCup(cup, locale) : `${describeSquadCup(cup, locale)} · ${describeMovement(cup.standing.movement).label}`}
              key={cup.cupId}
              name={cup.name}
              testId={`team-year-cup-${cup.cupId}`}
              to={pathTo('cupSquadPoints', { leagueCode, year, cupId: cup.cupId, squadId })}
            />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty testId="team-year-cups-none">{displayString('page.championships.yearNoCups')}</SectionEmpty>
      )}
    </SectionCard>
  );
}
