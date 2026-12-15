import { useQuery } from '@tanstack/react-query';
import {
  confirmLeagueSetupSettings,
  dismissLeagueSetupGuide,
  getLeagueSetupGuideOptions,
  getLeagueSetupGuideQueryKey,
  type LeagueSetupGuideDto,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';

/** A league's setup guide read: what a write that completes one of its steps makes stale. */
export function setupGuideReads(leagueId: string) {
  return [readsOf(getLeagueSetupGuideQueryKey, { path: { id: leagueId } })];
}

/**
 * A league's setup guide (#2705), read only for a commissioner: the API works out every step and
 * whether the guide shows, and the web shows its answer. `enabled` is false for anyone else.
 */
export function useLeagueSetupGuideQuery(leagueId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    ...getLeagueSetupGuideOptions({ path: { id: leagueId } }),
    select: (answer) => answer.guide,
    enabled: enabled && Boolean(leagueId),
    retry: false,
  });
}

/** A commissioner confirms the league's settings (the guide's REVIEW_SETTINGS step). */
export function useConfirmLeagueSetupSettings(leagueId: string) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<LeagueSetupGuideDto> => {
      const response = await confirmLeagueSetupSettings({ path: { id: leagueId } });
      return response.data.guide;
    },
    invalidates: setupGuideReads(leagueId),
  });
}

/** A commissioner dismisses the guide for the whole league; nothing reopens it. */
export function useDismissLeagueSetupGuide(leagueId: string) {
  return useInvalidatingMutation({
    mutationFn: async (): Promise<LeagueSetupGuideDto> => {
      const response = await dismissLeagueSetupGuide({ path: { id: leagueId } });
      return response.data.guide;
    },
    invalidates: setupGuideReads(leagueId),
  });
}
