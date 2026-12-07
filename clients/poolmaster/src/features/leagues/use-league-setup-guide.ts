import { useQuery } from '@tanstack/react-query';
import {
  confirmLeagueSetupSettings,
  dismissLeagueSetupGuide,
  getLeagueSetupGuide,
  type LeagueSetupGuideDto,
} from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

/**
 * A league's setup guide (#2705), read only for a commissioner: the API works out every step and
 * whether the guide shows, and the web shows its answer. `enabled` is false for anyone else.
 */
export function useLeagueSetupGuideQuery(leagueId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: QueryKeys.leagueSetupGuide.byLeague(leagueId),
    queryFn: async (): Promise<LeagueSetupGuideDto> => {
      const response = await getLeagueSetupGuide({ path: { id: leagueId } });
      if (!response.data?.guide) {
        throwApiError(response.error, 'League setup guide response is missing data.');
      }
      return response.data.guide;
    },
    enabled: enabled && Boolean(leagueId),
    retry: false,
  });
}

/** A commissioner confirms the league's settings (the guide's REVIEW_SETTINGS step). */
export function useConfirmLeagueSetupSettings(leagueId: string) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<LeagueSetupGuideDto> => {
      const response = await confirmLeagueSetupSettings({ path: { id: leagueId } });
      if (!response.data?.guide) {
        throwApiError(response.error, 'Confirming league settings did not return the guide.');
      }
      return response.data.guide;
    },
    invalidates: [QueryKeys.leagueSetupGuide.byLeague(leagueId)],
  });
}

/** A commissioner dismisses the guide for the whole league; nothing reopens it. */
export function useDismissLeagueSetupGuide(leagueId: string) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<LeagueSetupGuideDto> => {
      const response = await dismissLeagueSetupGuide({ path: { id: leagueId } });
      if (!response.data?.guide) {
        throwApiError(response.error, 'Dismissing the setup guide did not return the guide.');
      }
      return response.data.guide;
    },
    invalidates: [QueryKeys.leagueSetupGuide.byLeague(leagueId)],
  });
}
