import { displayString } from '@poolmaster/contract/display-strings';
import { Award } from 'lucide-react';
import type { SquadPerpetualPlateDto } from '@/lib/api';
import { ErrorState, Icon, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import { describePlateWinners, describeWonPlate, perpetualTrophyKey } from './perpetual-trophy-view';
import { usePerpetualTrophiesQuery } from './use-championship-query';

/**
 * Perpetual trophies on the Trophy case (#874, #2024): one per contest setup the league runs Season
 * after Season, from its first Season, with a plate per Season naming its winners. The names come
 * from the API.
 */
export function PerpetualTrophies({ leagueId }: { leagueId: string }) {
  const trophiesQuery = usePerpetualTrophiesQuery(leagueId);

  if (trophiesQuery.isError) {
    return <ErrorState body={displayString('page.championships.perpetualTrophiesWeCouldnT')} onRetry={() => void trophiesQuery.refetch()} testId="perpetual-trophies-error" />;
  }
  const trophies = trophiesQuery.data ?? [];
  if (!trophies.length) {
    return null;
  }

  return (
    <SectionCard bare testId="perpetual-trophies" title={displayString('page.championships.perpetualTrophiesPerpetualTrophies')}>
      {trophies.map((trophy) => (
        <SectionCard
          headingLevel={3}
          key={perpetualTrophyKey(trophy)}
          testId={`perpetual-trophy-${perpetualTrophyKey(trophy)}`}
          title={(
            <>
              <Icon icon={Award} size={18} tone="primary" />
              {trophy.name}
            </>
          )}
          trailing={trophy.sportLeagueName}
        >
          <SectionRows>
            {trophy.plates.map((plate) => (
              <SectionRow
                facts={describePlateWinners(plate)}
                key={plate.seasonId}
                name={plate.seasonName}
                testId={`perpetual-plate-${plate.seasonId}`}
              />
            ))}
          </SectionRows>
        </SectionCard>
      ))}
    </SectionCard>
  );
}

/** The perpetual trophy plates a squad's name is on, as rows of its trophy case (#874), in the API's order. */
export function SquadPerpetualPlates({ plates }: { plates: SquadPerpetualPlateDto[] }) {
  return plates.map((won) => (
    <SectionRow
      key={`${perpetualTrophyKey(won.trophy)}-${won.plate.seasonId}`}
      layout="stacked"
      name={(
        <>
          <Icon icon={Award} inline size={16} tone="muted" />
          {describeWonPlate(won)}
        </>
      )}
      testId={`team-history-plate-${perpetualTrophyKey(won.trophy)}-${won.plate.seasonId}`}
    />
  ));
}
