import { useQuery } from '@tanstack/react-query';
import { listLeagueInvitations, type ListLeagueInvitationsResponse } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** A league's invitations still waiting on an answer, newest first, and the join link to share, for Commissioner tools › Invites. No league reads nothing. */
export function useLeagueInvitationsQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.leagueInvitations.byLeague(leagueId),
    queryFn: async (): Promise<ListLeagueInvitationsResponse> => {
      const response = await listLeagueInvitations({ path: { id: leagueId } });
      if (!response.data?.invitations) {
        throwApiError(response.error, 'League invitation list response is missing data.');
      }
      return response.data;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}
