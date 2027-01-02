import { useOutletContext } from 'react-router';
import type { SportLeagueDto } from '@/lib/api';

/** What every view of the League page is about: the sport league. */
export type LeaguePageContext = { sportLeague: SportLeagueDto };

/** The League page context, for a view under `LeaguePageLayout`. */
export function useLeaguePage(): LeaguePageContext {
  return useOutletContext<LeaguePageContext>();
}
