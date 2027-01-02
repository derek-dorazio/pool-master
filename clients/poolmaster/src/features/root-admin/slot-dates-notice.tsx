import { LinkButton, Notice } from '@/features/shared/ui';
import { useSeasonsNeedingDatesQuery } from '@/features/contests/use-sport-league-seasons';
import { seasonsNeedingDatesText } from './league-structure-rows';

/**
 * The League page's banner for slots that need dates (#1924): a slot its provider places by date
 * window with no window, or only a tentative one, in a Season the sync reads. The API says
 * which Seasons have some and how many; this goes away once none do.
 */
export function SlotDatesNotice({ sportLeagueId, seasonPath }: { sportLeagueId: string; seasonPath: string }) {
  const seasonsQuery = useSeasonsNeedingDatesQuery(sportLeagueId);
  const text = seasonsNeedingDatesText(seasonsQuery.data ?? []);
  if (text === null) return null;
  return (
    <Notice
      action={(
        <LinkButton data-testid="root-admin-league-slot-dates-open" size="sm" to={seasonPath} variant="secondary">
          Open Season slots
        </LinkButton>
      )}
      data-testid="root-admin-league-slot-dates-notice"
      title="Slots need dates"
      tone="warning"
    >
      {`These Seasons have slots with no dates or only tentative ones: ${text}.`}
    </Notice>
  );
}
