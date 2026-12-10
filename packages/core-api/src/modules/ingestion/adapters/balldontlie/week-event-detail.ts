/**
 * A rating window's week event as its feed reads it (#2030, 26.4d): the week's regular-season games,
 * each a one-game match with no place, and their teams as its field. The vendor has no event for a
 * week, so the detail is named by the Season's provider id, as the Season's slate is (`SEASON_SLATE`,
 * #2338), and carries no plays: the event and its slot already stand, and the slate places each game
 * in its week's slot by its start.
 */

import { ProviderEventIdKind, type Sport } from '@poolmaster/shared/domain';
import type { ProviderParticipant, ProviderScheduledGame, SportEventDetail } from '../../core/provider-interface';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';

/**
 * The week's detail from its games and their teams; null for a week with no dated game, which has
 * nothing to read. The events sync makes a week event only for a week with games (26.4c), so null
 * is not expected here. If it comes, the field sync records a failed run ("no event detail") and
 * writes nothing: the existing event is left as it is, and no finding is raised. A null here does
 * not mean the feed dropped the event (#2431).
 */
export function weekEventDetail(input: {
  providerSeasonId: string;
  sport: Sport;
  participants: ProviderParticipant[];
  games: ProviderScheduledGame[];
}): SportEventDetail | null {
  const times = input.games.flatMap((game) => (game.scheduledAt === null ? [] : [game.scheduledAt.at.getTime()]));
  if (times.length === 0) return null;
  return {
    externalId: input.providerSeasonId,
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: input.sport,
    startDate: new Date(Math.min(...times)),
    endDate: new Date(Math.max(...times)),
    providerSlots: [],
    participants: input.participants,
    games: input.games,
  };
}
