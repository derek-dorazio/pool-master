import { enumLabel, enumLine } from '@poolmaster/contract/display-strings';
import { formatDateTimeDisplay, type DisplayPreferences } from '@/features/shared/ui';
import type { SportLeagueSyncDto } from '@/lib/api';
import { syncRunOutcomeText } from './sync-run-outcome-text';

/** A sync's last run as one line: when it was queued, then its outcome (#2095). */
export function lastRunText(sync: Pick<SportLeagueSyncDto, 'lastRun'>, preferences: DisplayPreferences): string {
  const run = sync.lastRun;
  if (run === null) return 'Never run';
  return `Last run ${formatDateTimeDisplay(run.createdAt, preferences)} · ${syncRunOutcomeText(run)}`;
}

/**
 * What drives the sync: nothing while it is off (and why); else its provider, then the webhook,
 * the one ingestion schedule or a load, and the gap expected between loads where one is set.
 */
export function syncModeText(sync: Pick<SportLeagueSyncDto, 'mode' | 'offReason' | 'providerName' | 'expectedGapMinutes'>): string {
  if (sync.offReason !== null) return enumLabel('SportLeagueSyncOffReason', sync.offReason);
  const expected = sync.expectedGapMinutes === null ? [] : [`Expected every ${String(sync.expectedGapMinutes)} min while an event is in play`];
  return [...(sync.providerName === null ? [] : [sync.providerName]), enumLine('SportLeagueSyncMode', sync.mode), ...expected].join(' · ');
}
