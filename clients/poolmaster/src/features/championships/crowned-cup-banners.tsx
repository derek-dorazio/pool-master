import { displayString } from '@poolmaster/contract/display-strings';
import type { CupDto } from '@/lib/api';
import { useDisplayPreferences, formatAndList, Notice } from '@/features/shared/ui';
import { cupLeaders, recentlyCrownedCups } from './cup-view';

/**
 * "{team} won the 2026 PGA TOUR Season Cup", for each cup crowned in the last few days, as the API
 * says (#2036). Cups crown on their own, so this is how the league hears of it on League Home
 * and the Trophy case. Nothing for a cup nobody won on points.
 */
export function CrownedCupBanners({ cups }: { cups: CupDto[] }) {
  const { locale } = useDisplayPreferences();
  const crowned = recentlyCrownedCups(cups).flatMap((cup) => {
    const winners = cupLeaders(cup);
    return winners.length ? [{ cup, names: formatAndList(winners.map((row) => row.squadName), locale) }] : [];
  });
  if (!crowned.length) {
    return null;
  }
  return (
    <div className="space-y-2" data-testid="crowned-cups">
      {crowned.map(({ cup, names }) => (
        <Notice data-testid={`crowned-cup-${cup.id}`} key={cup.id} title={displayString('word.cupCrownedTitle', { names, cup: cup.name })} tone="success">
          {displayString('word.cupCrownedBody')}
        </Notice>
      ))}
    </div>
  );
}
