import { displayString } from '@poolmaster/contract/display-strings';
import type { SquadYearHistoryDto } from '@/lib/api';
import { buildLeagueCupSquadPath } from '@/features/leagues/league-routing';
import { SectionCard, SectionEmpty, SectionRow, SectionRows, useDisplayPreferences } from '@/features/shared/ui';
import { describeMovement } from './cup-view';
import { describeSquadCup } from './squad-year-view';
import { useChampionshipsRoute } from './use-championships-route';

/** A team's place in each cup on show in one year (#4122), each opening its points in that cup. */
export function TeamYearCupsSection({ cups, squadId }: { cups: SquadYearHistoryDto['cups']['places']; squadId: string }) {
  const { leagueCode, year } = useChampionshipsRoute();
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
              to={buildLeagueCupSquadPath(leagueCode, year, cup.cupId, squadId)}
            />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty testId="team-year-cups-none">{displayString('page.championships.yearNoCups')}</SectionEmpty>
      )}
    </SectionCard>
  );
}
