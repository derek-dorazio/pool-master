import { DetailsPeek } from '@/features/shared/ui';
import { useEntryPeek } from './use-entry-peek';

/**
 * The (i) after an entry's name (#1564): rows name an entry alone, and this peek says whose it
 * is, the team's name and its owners (`useEntryPeek`, which a `DataGrid`'s name column takes itself).
 */
export function EntryDetailsPeek({
  className,
  entryName,
  leagueCode,
  leagueId,
  squadId,
  testId,
}: {
  className?: string;
  entryName: string;
  leagueCode: string;
  leagueId: string;
  squadId: string;
  testId: string;
}) {
  const peekOf = useEntryPeek({ leagueCode, leagueId });
  return <DetailsPeek className={className} {...peekOf({ entryName, squadId, testId })} />;
}
