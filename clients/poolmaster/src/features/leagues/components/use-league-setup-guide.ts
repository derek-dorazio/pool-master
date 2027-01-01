import { displayString } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import {
  confirmLeagueSetupSettingsMutation,
  dismissLeagueSetupGuideMutation,
  getLeagueSetupGuideOptions,
  getLeagueSetupGuideQueryKey,
} from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';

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
export const confirmSetupSettingsWrite = apiWrite(confirmLeagueSetupSettingsMutation, {
  invalidates: (_answer, request) => setupGuideReads(request.path.id),
  saved: () => ({ title: displayString('page.setupGuide.settingsReviewed'), tone: 'success' }),
  log: { feature: 'league-setup-guide', action: 'league.setupGuide.confirmSettings' },
});

/** A commissioner dismisses the guide for the whole league; nothing reopens it, so it asks first. */
export const dismissSetupGuideWrite = apiWrite(dismissLeagueSetupGuideMutation, {
  invalidates: (_answer, request) => setupGuideReads(request.path.id),
  asks: {
    title: () => displayString('page.setupGuide.hideTitle'),
    sentence: () => displayString('page.setupGuide.hideDescription'),
    confirmLabel: displayString('page.setupGuide.hideConfirm'),
  },
  saved: () => ({ title: displayString('page.setupGuide.hidden'), tone: 'success' }),
  refused: { fallback: displayString('page.setupGuide.hideFailed') },
  log: { feature: 'league-setup-guide', action: 'league.setupGuide.dismiss' },
});
