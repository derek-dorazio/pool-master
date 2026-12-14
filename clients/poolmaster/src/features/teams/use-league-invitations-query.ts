import { useQuery } from '@tanstack/react-query';
import { listLeagueInvitations, type LeagueInvitationDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/** A league's invitations still waiting on an answer, for Commissioner tools › Invites. No league reads nothing. */
export function useLeagueInvitationsQuery(leagueId: string) {
  return useQuery({
    queryKey: QueryKeys.leagueInvitations.byLeague(leagueId),
    queryFn: async (): Promise<LeagueInvitationDto[]> => {
      const response = await listLeagueInvitations({ path: { id: leagueId } });
      if (!response.data?.invitations) {
        throwApiError(response.error, 'League invitation list response is missing data.');
      }
      return response.data.invitations;
    },
    enabled: Boolean(leagueId),
    retry: false,
  });
}
