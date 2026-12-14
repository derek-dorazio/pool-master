import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AutoAssignSportEventPricesRequest } from '@poolmaster/shared/dto';
import { previewEventSlotPrices } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';

/**
 * What the values would charge the slot's best and worst participant (#2107), as the API prices
 * them; the API refuses values that contradict each other, and the dialog shows its reason.
 */
export function usePricePreviewQuery(eventId: string, seasonSlotId: string, pricing: AutoAssignSportEventPricesRequest | null, enabled: boolean) {
  // The profile the values started from changes no price, so the preview takes the five values alone.
  const values = {
    salaryCap: pricing?.salaryCap ?? 0,
    unit: pricing?.unit ?? 0,
    topSharePercent: pricing?.topSharePercent ?? 0,
    floorSharePercent: pricing?.floorSharePercent ?? 0,
    steepness: pricing?.steepness ?? 0,
  };
  return useQuery({
    queryKey: QueryKeys.rootAdmin.manageSport.slotPricePreview(eventId, seasonSlotId, values),
    queryFn: async () => {
      const response = await previewEventSlotPrices({ path: { eventId, seasonSlotId }, query: values });
      if (!response.data) {
        throwApiError(response.error, 'Price preview response is missing data.');
      }
      return response.data;
    },
    enabled: enabled && pricing !== null,
    placeholderData: keepPreviousData,
    retry: false,
  });
}
