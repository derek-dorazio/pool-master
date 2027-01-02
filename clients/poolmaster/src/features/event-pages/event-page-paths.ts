import type { ContestType } from '@poolmaster/contract';
import { pathTo } from '@/features/app-shell/navigation/pages';

/** How to Play, every contest type explained. */
export const HOW_TO_PLAY_PATH = pathTo('howToPlay');

/** How to Play at one sport, named by its URL segment: where an event page's breadcrumb goes back to. */
export function buildHowToPlaySportPath(sportUrlSegment: string): string {
  return `${HOW_TO_PLAY_PATH}?sport=${encodeURIComponent(sportUrlSegment)}`;
}

/**
 * How to Play opened on one way to play (#1392), at the contest's sport when it has one: where a
 * contest page sends a member who wants its rules explained. `format` opens the way to play's tile,
 * and the anchor is the tile's own, which brings it into view.
 */
export function buildHowToPlayFormatPath(sportUrlSegment: string | null, contestType: ContestType): string {
  const format = `format=${encodeURIComponent(contestType)}`;
  const page = sportUrlSegment ? `${buildHowToPlaySportPath(sportUrlSegment)}&${format}` : `${HOW_TO_PLAY_PATH}?${format}`;
  return `${page}#${howToPlayFormatAnchor(contestType)}`;
}

/** The anchor of a way to play's tile on How to Play, which the tile answers to (`ExpandableTile`). */
export function howToPlayFormatAnchor(contestType: ContestType): string {
  return `how-to-play-${contestType.toLowerCase().replaceAll('_', '-')}`;
}
