import type { SportLeagueSyncHealth } from '@poolmaster/contract';
import { EnumBadge, Text } from '@/features/shared/ui';

/** Sync health in a page header, named beside its badge so it never reads as the status badge next to it. Nothing until it is read. */
export function HeaderSyncHealth({ health }: { health: SportLeagueSyncHealth | undefined }) {
  if (health === undefined) return null;
  return (
    <>
      <Text tone="muted">Syncs</Text>
      <EnumBadge enum="SportLeagueSyncHealth" value={health} />
    </>
  );
}
