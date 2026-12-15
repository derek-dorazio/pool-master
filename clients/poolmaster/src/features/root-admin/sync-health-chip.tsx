import { enumLabel } from '@poolmaster/shared/display-strings';
import { SportLeagueSyncHealth } from '@poolmaster/shared/domain';
import { Chip, type ChipProps } from '@/features/shared/ui';

const SYNC_HEALTH_TONES: Record<SportLeagueSyncHealth, ChipProps['tone']> = {
  [SportLeagueSyncHealth.OK]: 'success',
  [SportLeagueSyncHealth.ERROR]: 'danger',
  [SportLeagueSyncHealth.NOT_RUN_YET]: 'neutral',
  [SportLeagueSyncHealth.OFF]: 'inactive',
};

/**
 * A sync health as its chip: OK green, ERROR red, NOT RUN YET grey, OFF faded. A grid's Sync
 * health column names it already; a page header, where it sits beside the status chip, names it
 * in the chip ("Syncs: OFF") so the two never read as one fact.
 */
export function SyncHealthChip({ health, named = false }: { health: SportLeagueSyncHealth; named?: boolean }) {
  const label = enumLabel('SportLeagueSyncHealth', health);
  return <Chip tone={SYNC_HEALTH_TONES[health]}>{named ? `Syncs: ${label}` : label}</Chip>;
}
