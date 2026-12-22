import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  changeProviderSyncFindingStatus,
  countProviderSyncFindingsOptions,
  getProviderSyncFindingOptions,
  linkProviderSyncFindingSlot,
  listProviderSyncFindingsOptions,
  listProviderSyncFindingSlotChoicesOptions,
  mapProviderSyncFindingParticipant,
  previewEventSlotResettleOptions,
  previewEventSlotResettleQueryKey,
  rerunProviderSyncFindingRatings,
  resettleEventSlot,
  writeSportLeagueProviderIdentityMappings,
  type ChangeProviderSyncFindingStatusRequest,
  type CountProviderSyncFindingsResponse,
  type GetProviderSyncFindingResponse,
  type ListProviderSyncFindingSlotChoicesResponse,
  type ListProviderSyncFindingsResponse,
  type ProviderIdentityMappingsResponse,
  type ProviderSyncFindingDto,
  type SlotResettleResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import { sportLeagueReads } from '@/features/contests/use-bracket-round-label';
import { activityReads } from './use-activity';
import { participantReads } from './use-sport-catalog';
import { sportLeagueAdminReads } from './use-sport-league-page';
import { sportLeagueOverviewReads } from './use-sport-league-overviews';
import { syncFindingReads } from './sync-finding-reads';
import { upcomingStartReads } from './use-upcoming-starts';

/** What a change to a finding refreshes: the findings, the Sports page's counts of them, and Upcoming starts, which lists the start findings. */
function findingChangeReads(): QueryKey[] {
  return [...syncFindingReads(), ...sportLeagueOverviewReads(), ...upcomingStartReads()];
}

/** Every sync finding kept (#1999), read whole and filtered in the grid. */
export function useSyncFindingsQuery() {
  return useQuery({
    ...listProviderSyncFindingsOptions(),
    select: (answer: ListProviderSyncFindingsResponse) => answer.findings,
    retry: false,
  });
}

/** How often the Findings menu reads its count again, so a finding the sync raises shows within a minute. */
const FINDING_COUNTS_REFRESH_MS = 60_000;

/** The Findings menu's count (#3308): how many findings need an action now, as the API counts them. */
export function useSyncFindingCountsQuery() {
  return useQuery({
    ...countProviderSyncFindingsOptions(),
    select: (answer: CountProviderSyncFindingsResponse) => answer.needsAction,
    refetchInterval: FINDING_COUNTS_REFRESH_MS,
    retry: false,
  });
}

/** One sync finding, as the map participant page reads it. */
export function useSyncFindingQuery(findingId: string) {
  return useQuery({
    ...readWhenKnown(getProviderSyncFindingOptions, findingId === '' ? null : { path: { findingId } }),
    select: (answer: GetProviderSyncFindingResponse) => answer.finding,
    retry: false,
  });
}

/**
 * Resolves, waives (with a note) or reopens a finding, from the status the screen shows (#3022):
 * a finding the sync moved since is refused with SYNC_FINDING_STATUS_CHANGED, not overwritten.
 */
export function useChangeSyncFindingStatus(seen: { id: string; status: ChangeProviderSyncFindingStatusRequest['seenStatus'] }, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (change: Omit<ChangeProviderSyncFindingStatusRequest, 'seenStatus'>): Promise<ProviderSyncFindingDto> => {
      const response = await changeProviderSyncFindingStatus({ path: { findingId: seen.id }, body: { ...change, seenStatus: seen.status } });
      return response.data.finding;
    },
    invalidates: findingChangeReads(),
    onSuccess: options.onSuccess,
  });
}

/** Maps an unmapped participant finding's feed id to a participant, which resolves it. */
export function useMapSyncFindingParticipant(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (participantId: string): Promise<ProviderSyncFindingDto> => {
      const response = await mapProviderSyncFindingParticipant({ path: { findingId }, body: { participantId } });
      return response.data.finding;
    },
    invalidates: [...findingChangeReads(), ...participantReads()],
    onSuccess: options.onSuccess,
  });
}

/** The slots a tournament name finding can be linked to (#2011), read when "link to existing" opens. */
export function useSyncFindingSlotChoicesQuery(findingId: string, enabled: boolean) {
  return useQuery({
    ...readWhenKnown(listProviderSyncFindingSlotChoicesOptions, findingId === '' ? null : { path: { findingId } }),
    select: (answer: ListProviderSyncFindingSlotChoicesResponse) => answer.slots,
    enabled,
    retry: false,
  });
}

/** Adds a tournament name finding's name as a pattern of a slot, which resolves it (#2011). */
export function useLinkSyncFindingSlot(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (slotDefinitionId: string): Promise<ProviderSyncFindingDto> => {
      const response = await linkProviderSyncFindingSlot({ path: { findingId }, body: { slotDefinitionId } });
      return response.data.finding;
    },
    invalidates: [...findingChangeReads(), ...sportLeagueAdminReads(), ...sportLeagueReads(), ...seasonReads()],
    onSuccess: options.onSuccess,
  });
}

/**
 * Re-run ratings on a rating history finding (#2028): queues its league's rating job. The finding
 * stays open until a run finds the history, so only the list is read again.
 */
export function useRerunSyncFindingRatings(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<ProviderSyncFindingDto> => {
      const response = await rerunProviderSyncFindingRatings({ path: { findingId } });
      return response.data.finding;
    },
    invalidates: findingChangeReads(),
    onSuccess: options.onSuccess,
  });
}

/**
 * Map the league's definitions from an unmapped-value finding of a provider that names our own
 * keys (#3282): writes the league's missing mapping rows, which resolves the findings about the
 * values now mapped, so the list is read again.
 */
export function useWriteSyncFindingIdentityMappings(sportLeagueId: string, options: { onSuccess?: (answer: ProviderIdentityMappingsResponse) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<ProviderIdentityMappingsResponse> => {
      const response = await writeSportLeagueProviderIdentityMappings({ path: { sportLeagueId } });
      return response.data;
    },
    invalidates: findingChangeReads(),
    onSuccess: options.onSuccess,
  });
}

/** The event and Season slot a Re-settle finding names (18.B): its kinds always name both. */
export interface ResettleSubject {
  eventId: string;
  seasonSlotId: string;
}

/**
 * What a Re-settle of the finding's slot will do (18.B, #3300), read when its confirm opens and
 * again each time one does: the counts are the API's, as of the read.
 */
export function useSlotResettlePreviewQuery(subject: ResettleSubject, enabled: boolean) {
  return useQuery({
    ...previewEventSlotResettleOptions({ path: subject }),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/**
 * Re-settles the finding's slot (18.B): queues its job. The finding resolves once every contest is
 * settled again, in the background, so the findings and Activity are read again now and later.
 */
export function useResettleSyncFindingSlot(subject: ResettleSubject, options: { onSuccess?: (queued: SlotResettleResponse) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<SlotResettleResponse> => {
      const response = await resettleEventSlot({ path: subject });
      return response.data;
    },
    invalidates: [
      ...findingChangeReads(),
      ...activityReads(),
      // Every finding on the slot shares its preview, whichever event the read named.
      readsOf(previewEventSlotResettleQueryKey, { path: { seasonSlotId: subject.seasonSlotId } }),
    ],
    onSuccess: options.onSuccess,
  });
}
