import { listContestOfferingParticipantsOptions, type ListContestOfferingParticipantsResponse } from '@/lib/api';

/**
 * Who a contest of an offering covers, by name in the API's order (#3453), as a `CountPeek` reads
 * them: asked of its event and the Season slots it covers.
 */
export function offeringParticipantsQueryOptions(leagueId: string, { seasonSlotIds, sportEventId }: { seasonSlotIds: string[]; sportEventId: string }) {
  return {
    ...listContestOfferingParticipantsOptions({ path: { id: leagueId }, query: { seasonSlotIds, sportEventId } }),
    select: (answer: ListContestOfferingParticipantsResponse) => answer.participants,
  };
}
