import { useQuery } from '@tanstack/react-query';
import { listEventFieldCandidatesOptions, type ListEventFieldCandidatesResponse } from '@/lib/api';

/**
 * Who can be added to an event's field (#3136), as the API decides: its sport league's active
 * participants not on the field yet, or for a test event the league's test participants.
 */
export function useEventFieldCandidatesQuery(eventId: string) {
  return useQuery({
    ...listEventFieldCandidatesOptions({ path: { eventId } }),
    select: (answer: ListEventFieldCandidatesResponse) => answer.participants,
    retry: false,
  });
}
