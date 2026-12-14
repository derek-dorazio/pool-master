import { useQuery } from '@tanstack/react-query';
import {
  changeProviderSyncFindingStatus,
  getProviderSyncFinding,
  linkProviderSyncFindingSlot,
  rerunProviderSyncFindingRatings,
  listProviderSyncFindings,
  listProviderSyncFindingSlotChoices,
  mapProviderSyncFindingParticipant,
  previewEventSlotResettle,
  resettleEventSlot,
  type ChangeProviderSyncFindingStatusRequest,
  type ProviderSyncFindingDto,
  type ProviderSyncFindingSlotChoiceDto,
  type SlotResettleResponse,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

/** What a change to a finding refreshes: the findings, the Sports page's counts of them, and Upcoming starts, which lists the start findings. */
const FINDING_CHANGE_INVALIDATES = [QueryKeys.rootAdmin.syncFindings, QueryKeys.rootAdmin.manageSport.overviews, QueryKeys.rootAdmin.upcomingStarts] as const;

/** Every sync finding kept (#1999), read whole and filtered in the grid. */
export function useSyncFindingsQuery() {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.syncFindings,
    queryFn: async (): Promise<ProviderSyncFindingDto[]> => {
      const response = await listProviderSyncFindings();
      if (!response.data?.findings) throwApiError(response.error, 'Sync finding list response is missing data.');
      return response.data.findings;
    },
    retry: false,
  });
}

/** One sync finding, as the map participant page reads it. */
export function useSyncFindingQuery(findingId: string) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.syncFinding(findingId),
    queryFn: async (): Promise<ProviderSyncFindingDto> => {
      const response = await getProviderSyncFinding({ path: { findingId } });
      if (!response.data?.finding) throwApiError(response.error, 'Sync finding response is missing data.');
      return response.data.finding;
    },
    enabled: findingId !== '',
    retry: false,
  });
}

/** Resolves, waives (with a note) or reopens a finding. */
export function useChangeSyncFindingStatus(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (body: ChangeProviderSyncFindingStatusRequest): Promise<ProviderSyncFindingDto> => {
      const response = await changeProviderSyncFindingStatus({ path: { findingId }, body });
      if (!response.data?.finding) throwApiError(response.error, 'Sync finding status response is missing data.');
      return response.data.finding;
    },
    invalidates: FINDING_CHANGE_INVALIDATES,
    onSuccess: options.onSuccess,
  });
}

/** Maps an unmapped participant finding's feed id to a participant, which resolves it. */
export function useMapSyncFindingParticipant(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (participantId: string): Promise<ProviderSyncFindingDto> => {
      const response = await mapProviderSyncFindingParticipant({ path: { findingId }, body: { participantId } });
      if (!response.data?.finding) throwApiError(response.error, 'Participant mapping response is missing data.');
      return response.data.finding;
    },
    invalidates: [...FINDING_CHANGE_INVALIDATES, QueryKeys.rootAdmin.manageSport.participants],
    onSuccess: options.onSuccess,
  });
}

/** The slots a tournament name finding can be linked to (#2011), read when "link to existing" opens. */
export function useSyncFindingSlotChoicesQuery(findingId: string, enabled: boolean) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.syncFindingSlotChoices(findingId),
    queryFn: async (): Promise<ProviderSyncFindingSlotChoiceDto[]> => {
      const response = await listProviderSyncFindingSlotChoices({ path: { findingId } });
      if (!response.data?.slots) throwApiError(response.error, 'Slot choices response is missing data.');
      return response.data.slots;
    },
    enabled: enabled && findingId !== '',
    retry: false,
  });
}

/** Adds a tournament name finding's name as a pattern of a slot, which resolves it (#2011). */
export function useLinkSyncFindingSlot(findingId: string, options: { onSuccess?: (finding: ProviderSyncFindingDto) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (slotDefinitionId: string): Promise<ProviderSyncFindingDto> => {
      const response = await linkProviderSyncFindingSlot({ path: { findingId }, body: { slotDefinitionId } });
      if (!response.data?.finding) throwApiError(response.error, 'Slot link response is missing data.');
      return response.data.finding;
    },
    invalidates: [...FINDING_CHANGE_INVALIDATES, QueryKeys.rootAdmin.syncFindingSlotChoices(findingId), QueryKeys.rootAdmin.manageSport.leagues, QueryKeys.sportLeagues.all],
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
      if (!response.data?.finding) throwApiError(response.error, 'Re-run ratings response is missing data.');
      return response.data.finding;
    },
    invalidates: FINDING_CHANGE_INVALIDATES,
    onSuccess: options.onSuccess,
  });
}

/** The event and Season slot a Re-settle finding names (18.B): its kinds always name both. */
export interface ResettleSubject {
  eventId: string;
  seasonSlotId: string;
}

/** The contests a Re-settle of the finding's slot would reach (18.B), read when its confirm opens. */
export function useSlotResettlePlanQuery(subject: ResettleSubject, enabled: boolean) {
  return useQuery({
    queryKey: QueryKeys.rootAdmin.slotResettlePlan(subject.seasonSlotId),
    queryFn: async (): Promise<SlotResettleResponse> => {
      const response = await previewEventSlotResettle({ path: subject });
      if (!response.data) throwApiError(response.error, 'Re-settle preview response is missing data.');
      return response.data;
    },
    enabled,
    retry: false,
  });
}

/**
 * Re-settles the finding's slot (18.B): queues its job. The finding resolves once every contest is
 * settled again, in the background, so the findings and Activity are read again now and later.
 */
export function useResettleSyncFindingSlot(subject: ResettleSubject, options: { onSuccess?: (plan: SlotResettleResponse) => void } = {}) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<SlotResettleResponse> => {
      const response = await resettleEventSlot({ path: subject });
      if (!response.data) throwApiError(response.error, 'Re-settle response is missing data.');
      return response.data;
    },
    invalidates: [...FINDING_CHANGE_INVALIDATES, QueryKeys.rootAdmin.activity, QueryKeys.rootAdmin.slotResettlePlan(subject.seasonSlotId)],
    onSuccess: options.onSuccess,
  });
}
