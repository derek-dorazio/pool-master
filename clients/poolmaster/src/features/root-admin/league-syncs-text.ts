import { displayString, enumLabel, enumLine } from '@poolmaster/contract/display-strings';
import type { ComponentProps } from 'react';
import type { SectionRow } from '@/features/shared/ui';
import type { SportLeagueSyncDto } from '@/lib/api';
import { syncRunOutcomeText } from './sync-run-outcome-text';

/**
 * What drives the sync: nothing while it is off (and why); else its provider, then the webhook,
 * the one ingestion schedule or a load, and the gap expected between loads where one is set.
 */
function syncModeText(sync: Pick<SportLeagueSyncDto, 'mode' | 'offReason' | 'providerName' | 'expectedGapMinutes'>): string {
  if (sync.offReason !== null) return enumLabel('SportLeagueSyncOffReason', sync.offReason);
  const expected = sync.expectedGapMinutes === null ? [] : [displayString('page.rootAdmin.syncExpectedEvery', { minutes: sync.expectedGapMinutes })];
  return [...(sync.providerName === null ? [] : [sync.providerName]), enumLine('SportLeagueSyncMode', sync.mode), ...expected].join(' · ');
}

/** What a sync's row says on a league's and an event's Syncs card: what it is, what drives it, when it last ran and how that went (#2095). */
export function syncRowWords(sync: SportLeagueSyncDto) {
  const words = { name: enumLabel('ProviderSyncKind', sync.kind), facts: syncModeText(sync) };
  if (sync.lastRun === null) return { ...words, valueNone: displayString('page.rootAdmin.syncNeverRun') } satisfies Partial<ComponentProps<typeof SectionRow>>;
  return {
    ...words,
    note: syncRunOutcomeText(sync.lastRun),
    value: { kind: 'labelledDate', label: displayString('page.rootAdmin.syncLastRun'), value: sync.lastRun.createdAt },
  } satisfies Partial<ComponentProps<typeof SectionRow>>;
}
