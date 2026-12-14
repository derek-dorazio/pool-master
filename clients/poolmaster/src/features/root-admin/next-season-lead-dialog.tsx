import { ScheduleLeadDialog } from './schedule-lead-dialog';

/**
 * The schedule's next-Season lead (#3303): how many days before a league's current Season ends,
 * with no Season after it, Findings asks for the next one (NEXT_SEASON_MISSING). One value for
 * every league, fed or pushed; the API holds its range and says when a value is out of it.
 */
export function NextSeasonLeadDialog({ days, onClose }: { days: number; onClose: () => void }) {
  return (
    <ScheduleLeadDialog
      copy={{
        title: 'Next-Season lead',
        name: 'next-Season lead',
        fieldLabel: 'Days before a Season ends',
        factLabel: 'Asks for the next Season',
        daysPhrase: 'days before a Season ends',
        why: 'Findings shows "Next Season needed" for each league whose Season ends within this lead with no Season after it, so the yearly job is not missed.',
        testId: 'root-admin-next-season-lead-dialog',
      }}
      days={days}
      field="nextSeasonLeadDays"
      onClose={onClose}
    />
  );
}
