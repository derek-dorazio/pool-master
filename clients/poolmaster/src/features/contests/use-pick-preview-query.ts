import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  previewGamePicksOptions,
  previewRosterPicksOptions,
  type GamePickPreviewRequest,
  type RosterPickPreviewRequest,
} from '@/lib/api';

/**
 * A setup's pick screen before it is saved (#1612). The routes are POSTs that change nothing, so
 * they have generated query options like any read (#3274); the setup and the trial picks are the
 * request, and so the key: each tap and each change to the form reads afresh. No write invalidates
 * a preview: none changes the unsaved setup it shows, and a saved contest is read on its own pages.
 * A trial tap's answer replaces the screen without a loading flash: the last screen stays until it lands.
 */
const PREVIEW_QUERY_DEFAULTS = { placeholderData: keepPreviousData, retry: false, staleTime: Infinity } as const;

/** A roster setup's pick screen with the commissioner's trial picks, as the server draws it. */
export function useRosterPickPreviewQuery(leagueId: string, request: RosterPickPreviewRequest) {
  return useQuery({
    ...previewRosterPicksOptions({ path: { id: leagueId }, body: request }),
    ...PREVIEW_QUERY_DEFAULTS,
  });
}

/** A pick'em, bracket or survivor setup's pick screen with the commissioner's trial picks, as the server draws it. */
export function useGamePickPreviewQuery(leagueId: string, request: GamePickPreviewRequest) {
  return useQuery({
    ...previewGamePicksOptions({ path: { id: leagueId }, body: request }),
    ...PREVIEW_QUERY_DEFAULTS,
  });
}
