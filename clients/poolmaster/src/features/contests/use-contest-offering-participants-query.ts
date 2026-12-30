import { useQuery } from '@tanstack/react-query';
import { listContestOfferingParticipantsOptions, type ContestOfferingDto } from '@/lib/api';

/** How long the names stay fresh, so opening the same peek again while setting up reads nothing. */
const OFFERING_PARTICIPANTS_STALE_MS = 5 * 60_000;

/** An offering as its participants are asked for (#3453): its event and the Season slots it covers. */
export type OfferingAsked = Pick<ContestOfferingDto, 'seasonSlotIds' | 'sportEventId'>;

/**
 * Who a contest of an offering covers, by name (#3453), as the Covers peek reads or prefetches it.
 * Read only once someone opens the peek: the count shown before that is the offering's own
 * `participantCount`.
 */
export function offeringParticipantsQueryOptions(leagueId: string, { seasonSlotIds, sportEventId }: OfferingAsked) {
  return { ...listContestOfferingParticipantsOptions({ path: { id: leagueId }, query: { seasonSlotIds, sportEventId } }), staleTime: OFFERING_PARTICIPANTS_STALE_MS, retry: false };
}

/** The names the Covers peek shows, in the API's order. */
export function useContestOfferingParticipantsQuery(leagueId: string, offering: OfferingAsked) {
  return useQuery({ ...offeringParticipantsQueryOptions(leagueId, offering), select: (answer) => answer.participants });
}
