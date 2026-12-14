import {
  listEventSlotParticipants,
  listEventSlotTiers,
  type SportEventParticipantDto,
  type SportEventTierDto,
} from '@/lib/api';
import { QueryKeys } from '@/lib/query-keys';

const SHARED_EVENT_READ = { retry: false, staleTime: 5 * 60_000 } as const;

/** One slot's field, with that slot's tiers and prices (#2044): the one read and key, the root admin's too (#2635). */
export function slotFieldQueryOptions(sportEventId: string, seasonSlotId: string) {
  return {
    ...SHARED_EVENT_READ,
    queryKey: QueryKeys.sportEvents.slotField(sportEventId, seasonSlotId),
    queryFn: async (): Promise<SportEventParticipantDto[]> => {
      const response = await listEventSlotParticipants({ path: { eventId: sportEventId, seasonSlotId } });
      return response.data.participants;
    },
    enabled: sportEventId !== '' && seasonSlotId !== '',
  };
}

/** One slot's tiers (#2044), in tier order: the one read and key, the root admin's too (#2635). */
export function slotTiersQueryOptions(sportEventId: string, seasonSlotId: string) {
  return {
    ...SHARED_EVENT_READ,
    queryKey: QueryKeys.sportEvents.slotTiers(sportEventId, seasonSlotId),
    queryFn: async (): Promise<SportEventTierDto[]> => {
      const response = await listEventSlotTiers({ path: { eventId: sportEventId, seasonSlotId } });
      return response.data.tiers;
    },
    enabled: sportEventId !== '' && seasonSlotId !== '',
  };
}
