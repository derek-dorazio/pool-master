import { useQuery } from '@tanstack/react-query';
import { ContestType } from '@poolmaster/shared/domain';
import {
  listEventSlotParticipants,
  listEventSlotTiers,
  type ContestDto,
  type ContestEntryParticipantDetailDto,
  type SportEventParticipantDto,
  type SportEventTierDto,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { QueryKeys } from '@/lib/query-keys';
import { sportEventQueryOptions } from './use-contest-schedule';

/**
 * What a lineup pick shows beside its name on the contest page (#1740), by how the contest is
 * picked: a tiered pick its tier, a budget pick its price, and a random draw's nothing, since the
 * draw dealt it. Picks are pointers into the event's field, so the values are the field's own, as
 * the tier set of the slot the contest picks from holds them (#2044): the API names that slot.
 */
export type LineupPickValues =
  | { kind: 'tier'; tierNumberByFieldRowId: ReadonlyMap<string, number> }
  | { kind: 'price'; priceByFieldRowId: ReadonlyMap<string, number>; salaryCap: number | null }
  | { kind: 'none' };

const SHARED_EVENT_READ = { retry: false, staleTime: 5 * 60_000 } as const;

/** One slot's field, with that slot's tiers and prices (#2044): the one read and key, the root admin's too (#2635). */
export function slotFieldQueryOptions(sportEventId: string, seasonSlotId: string) {
  return {
    ...SHARED_EVENT_READ,
    queryKey: QueryKeys.sportEvents.slotField(sportEventId, seasonSlotId),
    queryFn: async (): Promise<SportEventParticipantDto[]> => {
      const response = await listEventSlotParticipants({ path: { eventId: sportEventId, seasonSlotId } });
      if (!response.data?.participants) {
        throwApiError(response.error, 'Event slot field response is missing data.');
      }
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
      if (!response.data?.tiers) {
        throwApiError(response.error, 'Event slot tiers response is missing data.');
      }
      return response.data.tiers;
    },
    enabled: sportEventId !== '' && seasonSlotId !== '',
  };
}

function useSlotFieldQuery(sportEventId: string, seasonSlotId: string, enabled: boolean) {
  const options = slotFieldQueryOptions(sportEventId, seasonSlotId);
  return useQuery({ ...options, enabled: enabled && options.enabled });
}

function useSlotTiersQuery(sportEventId: string, seasonSlotId: string, enabled: boolean) {
  const options = slotTiersQueryOptions(sportEventId, seasonSlotId);
  return useQuery({ ...options, enabled: enabled && options.enabled });
}

/**
 * The values a lineup contest's picks show for one of its events, read only while `enabled` (the
 * viewer has a lineup to show), from the tier set of `seasonSlotId`: the slot the contest picks
 * from on that event (`tierSetSeasonSlotId`), empty where it covers none. Undefined until the
 * reads it needs have answered; a failed read, or no slot to read, leaves the values off rather
 * than holding the picks back.
 */
export function useLineupPickValues(
  contestType: ContestDto['contestType'] | undefined,
  sportEventId: string,
  seasonSlotId: string,
  enabled: boolean,
): LineupPickValues | undefined {
  const isTiered = contestType === ContestType.TIERED;
  const isBudget = contestType === ContestType.BUDGET_PICK;
  const fieldQuery = useSlotFieldQuery(sportEventId, seasonSlotId, enabled && (isTiered || isBudget));
  const tiersQuery = useSlotTiersQuery(sportEventId, seasonSlotId, enabled && isTiered);
  const eventQuery = useQuery({ ...sportEventQueryOptions(sportEventId), enabled: enabled && isBudget && sportEventId !== '' });

  if (!contestType) {
    return undefined;
  }
  if ((!isTiered && !isBudget) || seasonSlotId === '') {
    return { kind: 'none' };
  }
  const field = fieldQuery.data;
  if (fieldQuery.isError) {
    return { kind: 'none' };
  }
  if (isTiered) {
    if (tiersQuery.isError) {
      return { kind: 'none' };
    }
    if (!field || !tiersQuery.data) {
      return undefined;
    }
    const tierNumberById = new Map(tiersQuery.data.map((tier) => [tier.id, tier.tierNumber]));
    const tierNumberByFieldRowId = new Map<string, number>();
    for (const row of field) {
      const tierNumber = row.valuation?.sportEventTierId ? tierNumberById.get(row.valuation.sportEventTierId) : undefined;
      if (tierNumber !== undefined) {
        tierNumberByFieldRowId.set(row.id, tierNumber);
      }
    }
    return { kind: 'tier', tierNumberByFieldRowId };
  }
  if (!field || (!eventQuery.data && !eventQuery.isError)) {
    return undefined;
  }
  const priceByFieldRowId = new Map<string, number>();
  for (const row of field) {
    if (row.valuation?.price !== null && row.valuation?.price !== undefined) {
      priceByFieldRowId.set(row.id, row.valuation.price);
    }
  }
  return { kind: 'price', priceByFieldRowId, salaryCap: eventQuery.data?.pricing?.salaryCap ?? null };
}

/** A budget lineup's spend: the prices of its picks in the event, or null where the contest is not a budget one. */
export function lineupSpend(
  picks: readonly Pick<ContestEntryParticipantDetailDto, 'sportEventParticipantId'>[],
  values: LineupPickValues | undefined,
): { spent: number; salaryCap: number | null } | null {
  if (values?.kind !== 'price') {
    return null;
  }
  const spent = picks.reduce((sum, pick) => sum + (values.priceByFieldRowId.get(pick.sportEventParticipantId) ?? 0), 0);
  return { spent, salaryCap: values.salaryCap };
}
