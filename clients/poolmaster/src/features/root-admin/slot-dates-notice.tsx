import { displayString } from '@poolmaster/contract/display-strings';
import { useSportLeagueSeasonsQuery } from '@/features/contests/use-sport-league-seasons';
import { actionOf, Notice } from '@/features/shared/ui';
import { seasonsNeedingDatesText } from './league-structure-rows';

/**
 * The League page's banner for slots that need dates (#1924): a slot its provider places by date
 * window with no window, or only a tentative one, in a Season the sync reads. The API decides
 * which slots need dates; this only names each such Season, and goes away once none do.
 */
export function SlotDatesNotice({ sportLeagueId, seasonPath }: { sportLeagueId: string; seasonPath: string }) {
  const seasonsQuery = useSportLeagueSeasonsQuery(sportLeagueId);
  const seasons = seasonsNeedingDatesText(seasonsQuery.data ?? []);
  if (seasons === null) return null;
  return (
    <Notice
      action={actionOf.goes({ label: displayString('page.rootAdmin.leagueSlotDatesOpen'), to: seasonPath, testId: 'root-admin-league-slot-dates-open' })}
      data-testid="root-admin-league-slot-dates-notice"
      title={displayString('page.rootAdmin.leagueSlotDates')}
      tone="warning"
    >
      {displayString('page.rootAdmin.leagueSlotDatesBody', { seasons })}
    </Notice>
  );
}
