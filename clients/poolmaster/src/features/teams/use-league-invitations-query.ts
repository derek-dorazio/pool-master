import { useQuery } from '@tanstack/react-query';
import { listLeagueInvitations, type ListLeagueInvitationsResponse } from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

/** A league's invitations still waiting on an answer, newest first, and the join link to share, for Commissioner tools › Invites. No league reads nothing. */
export function useLeagueInvitationsQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.leagueInvitations.byLeague(leagueId),
    queryFn: async (): Promise<ListLeagueInvitationsResponse> => {
      const response = await listLeagueInvitations({ path: { id: leagueId } });
      return response.data;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}
