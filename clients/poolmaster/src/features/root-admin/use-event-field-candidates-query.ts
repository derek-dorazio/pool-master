import { useQuery } from '@tanstack/react-query';
import { listEventFieldCandidates, type ParticipantDto } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * Who can be added to an event's field (#3136), as the API decides: its sport league's active
 * participants not on the field yet, or for a test event the league's test participants.
 */
export function useEventFieldCandidatesQuery(eventId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.eventFieldCandidates(eventId),
    queryFn: async (): Promise<ParticipantDto[]> => {
      const response = await listEventFieldCandidates({ path: { eventId } });
      if (!response.data?.participants) {
        throwApiError(response.error, 'The field candidates response is missing data.');
      }
      return response.data.participants;
    },
    retry: false,
  });
}
