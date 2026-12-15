import {
  listEventSlotParticipantsOptions,
  listEventSlotTiersOptions,
  type SportEventParticipantListResponse,
  type SportEventTierListResponse,
} from '@/lib/api';
import { readWhenKnown } from '@/lib/api-reads';

const SHARED_EVENT_READ = { retry: false, staleTime: 5 * 60_000 } as const;

function slotAsked(sportEventId: string, seasonSlotId: string) {
  return sportEventId !== '' && seasonSlotId !== '' ? { path: { eventId: sportEventId, seasonSlotId } } : null;
}

/** One slot's field, with that slot's tiers and prices (#2044): the one read, the root admin's too (#2635). */
export function slotFieldQueryOptions(sportEventId: string, seasonSlotId: string) {
  return {
    ...SHARED_EVENT_READ,
    ...readWhenKnown(listEventSlotParticipantsOptions, slotAsked(sportEventId, seasonSlotId)),
    select: (answer: SportEventParticipantListResponse) => answer.participants,
  };
}

/** One slot's tiers (#2044), in tier order: the one read, the root admin's too (#2635). */
export function slotTiersQueryOptions(sportEventId: string, seasonSlotId: string) {
  return {
    ...SHARED_EVENT_READ,
    ...readWhenKnown(listEventSlotTiersOptions, slotAsked(sportEventId, seasonSlotId)),
    select: (answer: SportEventTierListResponse) => answer.tiers,
  };
}
