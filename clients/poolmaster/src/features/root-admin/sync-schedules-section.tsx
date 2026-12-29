import type { ProviderSyncKind } from '@poolmaster/contract';
import { useMemo, useState } from 'react';
import { Button, DataGrid, QueryState, SectionCard, Text } from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { NextSeasonLeadDialog } from './next-season-lead-dialog';
import { SeasonLeadDialog } from './season-lead-dialog';
import { SyncScheduleDialog } from './sync-schedule-dialog';
import { syncScheduleColumns } from './sync-schedule-columns';
import { syncScheduleRows } from './sync-schedule-rows';
import { useIngestionScheduleQuery } from './use-ingestion-schedule';
import { useSettingsGroupQuery } from './use-settings-groups';

/**
 * The Providers page's sync schedules (#1873): the one schedule every sport league follows, a row
 * per sync, each opening its dialog to see and edit it, the Season lead every league goes in
 * season by (#2259), and the next-Season lead Findings asks for a league's next Season by (#3303). Read as its settings group, which says who last changed it.
 */
export function SyncSchedulesSection() {
  // The rows read the schedule as the API answers it (#2086); its settings group says who last changed it.
  const scheduleQuery = useIngestionScheduleQuery();
  const groupQuery = useSettingsGroupQuery('INGESTION_SCHEDULE_CONFIG');
  const [openKey, setOpenKey] = useState<ProviderSyncKind | null>(null);
  const [leadOpen, setLeadOpen] = useState(false);
  const [nextLeadOpen, setNextLeadOpen] = useState(false);
  const group = groupQuery.data;
  const schedule = scheduleQuery.data;
  const rows = useMemo(() => (schedule ? syncScheduleRows(schedule) : []), [schedule]);
  const openRow = rows.find((row) => row.key === openKey);

  return (
    <SectionCard padded testId="root-admin-sync-schedules" title="Sync schedules">
      <QueryState
        error={extractErrorMessage(scheduleQuery.error, { fallback: 'We could not load the sync schedules right now.' })}
        loading="Loading sync schedules..."
        query={scheduleQuery}
        testId="root-admin-sync-schedules-state"
      >
        {(loaded) => (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text data-testid="root-admin-season-lead">
                Leagues go in season {loaded.seasonLeadDays} days before a Season starts.
              </Text>
              <Button data-testid="root-admin-season-lead-open" onClick={() => setLeadOpen(true)} size="sm" variant="secondary">
                Season lead
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text data-testid="root-admin-next-season-lead">
                Findings asks for a league&apos;s next Season {loaded.nextSeasonLeadDays} days before its Season ends.
              </Text>
              <Button data-testid="root-admin-next-season-lead-open" onClick={() => setNextLeadOpen(true)} size="sm" variant="secondary">
                Next-Season lead
              </Button>
            </div>
            <DataGrid
              columns={syncScheduleColumns}
              data={rows}
              emptyMessage="No sync schedules."
              rowNoun="page.shared.gridRowSchedule"
              filterTestIdPrefix="root-admin-sync-schedules-filter"
              getRowId={(row) => row.key}
              openRowDialog={(row) => setOpenKey(row.key)}
              rowTestId={(row) => `root-admin-sync-schedule-${row.key}`}
              tableTestId="root-admin-sync-schedules-table"
              urlKey="syncSchedules"
            />
          </div>
        )}
      </QueryState>
      {openRow && group ? (
        <SyncScheduleDialog
          key={openRow.key}
          lastChange={group.updatedAt === null ? null : { at: group.updatedAt, by: group.updatedBy }}
          onClose={() => setOpenKey(null)}
          row={openRow}
        />
      ) : null}
      {leadOpen && schedule ? (
        <SeasonLeadDialog days={schedule.seasonLeadDays} onClose={() => setLeadOpen(false)} />
      ) : null}
      {nextLeadOpen && schedule ? (
        <NextSeasonLeadDialog days={schedule.nextSeasonLeadDays} onClose={() => setNextLeadOpen(false)} />
      ) : null}
    </SectionCard>
  );
}
