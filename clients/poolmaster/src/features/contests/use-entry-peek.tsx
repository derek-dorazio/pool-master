import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import type { DataGridPeek } from '@/features/shared/ui';
import { teamPeekQueryOptions } from '@/features/teams/use-league-squad-query';
import { EntryTeamCard } from './entry-team-card';

/** The entry a peek is about, and the team its card reads. */
export interface PeekedEntry {
  entryName: string;
  squadId: string;
  testId: string;
}

/**
 * What the (i) after an entry's name shows (#1564): the team that made it and its owners. The team
 * is read by its id when the peek first opens (a mouse starts the read as it arrives), once per
 * team, and not before.
 */
export function useEntryPeek({ leagueCode, leagueId }: { leagueCode: string; leagueId: string }): (entry: PeekedEntry) => DataGridPeek {
  const queryClient = useQueryClient();
  return ({ entryName, squadId, testId }) => ({
    children: <EntryTeamCard leagueCode={leagueCode} leagueId={leagueId} squadId={squadId} testId={testId} />,
    label: displayString('page.contests.peekAbout', { entry: entryName }),
    onHoverStart: () => {
      // A failed read shows in the card when it opens; starting it early needs no handler.
      queryClient.query(teamPeekQueryOptions(leagueId, squadId)).catch(() => undefined);
    },
    testId,
  });
}
