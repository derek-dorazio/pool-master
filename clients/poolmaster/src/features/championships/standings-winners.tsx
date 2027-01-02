import type { ComponentProps } from 'react';
import type { ChampionshipStandingRowDto, CupStandingRowDto } from '@/lib/api';
import { formatCupPointsCount, useDisplayPreferences, WinnersBanner } from '@/features/shared/ui';

/** The winners of a year's championship or of one cup, from its standings, with the viewer's own team's finish. */
export function StandingsWinners({ kind, mySquadId, standings, testId }: {
  kind: ComponentProps<typeof WinnersBanner>['kind'];
  mySquadId: string | null;
  standings: readonly (ChampionshipStandingRowDto | CupStandingRowDto)[];
  testId: string;
}) {
  const { locale } = useDisplayPreferences();
  const mine = standings.find(({ squadId }) => squadId === mySquadId);
  return (
    <WinnersBanner
      kind={kind}
      rows={standings.map((row) => ({
        id: row.squadId,
        name: row.squadName,
        podiumPlace: row.podiumPlace,
        score: { kind: 'text', text: formatCupPointsCount(row.points, locale) },
      }))}
      testId={testId}
      yourFinish={mine ? { entryCount: standings.length, rows: [mine] } : null}
    />
  );
}
