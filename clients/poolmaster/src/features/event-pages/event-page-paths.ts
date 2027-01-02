import type { ContestType } from '@poolmaster/contract';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { sportLeagueChoiceSearch } from '@/features/sport-leagues/components';

/**
 * How to Play opened on one way to play (#1392), at the contest's sport when it has one: where a
 * contest page sends a member who wants its rules explained. `format` opens the way to play's tile,
 * and the anchor is the tile's own, which brings it into view.
 */
export function buildHowToPlayFormatPath(sportUrlSegment: string | null, contestType: ContestType): string {
  const search = new URLSearchParams(sportLeagueChoiceSearch(sportUrlSegment));
  search.set('format', contestType);
  return `${pathTo('howToPlay')}?${search.toString()}#${howToPlayFormatAnchor(contestType)}`;
}

/** The anchor of a way to play's tile on How to Play, which the tile answers to (`ExpandableTile`). */
export function howToPlayFormatAnchor(contestType: ContestType): string {
  return `how-to-play-${contestType.toLowerCase().replaceAll('_', '-')}`;
}
