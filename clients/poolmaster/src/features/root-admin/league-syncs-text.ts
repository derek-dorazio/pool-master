import { enumLabel } from '@poolmaster/shared/display-strings';
import { SportLeagueSyncMode } from '@poolmaster/shared/domain';
import { formatDateTimeDisplay, type DisplayPreferences } from '@/features/shared/ui';
import type { SportLeagueSyncDto } from '@/lib/api';
import { syncRunOutcomeText } from './sync-run-outcome-text';

/** A sync's last run as one line: when it was queued, then its outcome (#2095). */
export function lastRunText(sync: Pick<SportLeagueSyncDto, 'lastRun'>, preferences: DisplayPreferences): string {
  const run = sync.lastRun;
  if (run === null) return 'Never run';
  return `Last run ${formatDateTimeDisplay(run.createdAt, preferences)} · ${syncRunOutcomeText(run)}`;
}

/** What drives the sync: nothing while it is off (and why), else the webhook or the one ingestion schedule. */
export function syncModeText(sync: Pick<SportLeagueSyncDto, 'mode' | 'offReason'>): string {
  if (sync.offReason !== null) return enumLabel('SportLeagueSyncOffReason', sync.offReason);
  return sync.mode === SportLeagueSyncMode.WEBHOOK ? 'Follows the webhook, with a poll while an event is live' : 'Runs on the ingestion schedule';
}
