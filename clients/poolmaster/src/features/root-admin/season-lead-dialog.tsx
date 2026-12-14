import { ScheduleLeadDialog } from './schedule-lead-dialog';

/**
 * The schedule's Season lead (#2259): how many days before a Season starts its league counts as in
 * season, so its opening slot's field (odds, spreads) syncs at the in-season interval before the
 * first game. One value for every league; the API holds its range and says when a value is out of it.
 */
export function SeasonLeadDialog({ days, onClose }: { days: number; onClose: () => void }) {
  return (
    <ScheduleLeadDialog
      copy={{
        title: 'Season lead',
        name: 'Season lead',
        fieldLabel: 'Days before a Season starts',
        factLabel: 'In season from',
        daysPhrase: 'days before a Season starts',
        why: "Each league's opening slot syncs its field, odds and spreads at the in-season interval before the first game.",
        testId: 'root-admin-season-lead-dialog',
      }}
      days={days}
      field="seasonLeadDays"
      onClose={onClose}
    />
  );
}
