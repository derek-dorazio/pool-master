/**
 * A rating window's weeks in a Season's slate (#2030, slice 26.4). The rating service names the
 * calendar-week Season slots whose Games a short window still needs (`windowSlotsNeeded`); the events
 * sync reads that week's regular-season games and adds them to the Season's slate as plays of the
 * regular season with no week of their own, which the slot matcher places in the slot by its week.
 */
import { latestStart, ProviderEventIdKind, ProviderSeasonType, seasonPlace, type ProviderSlotPlay } from '@poolmaster/shared/domain';
import type { ProviderRegularSeasonGame } from '../ingestion/core/provider-interface';
import type { ProviderEventDetailSummary } from './provider-season-schedule-reader';

/** The place of a regular-season game the feed names no week for (#2142): its season type alone. */
const REGULAR_SEASON_PLACE = seasonPlace(ProviderSeasonType.REGULAR_SEASON);

type SlateEvent = ProviderEventDetailSummary & { externalId: string };

/** Each regular-season game as one play of the regular season, with its teams and its id. */
export function regularSeasonPlays(games: readonly ProviderRegularSeasonGame[]): ProviderSlotPlay[] {
  return games.map((game) => ({ place: REGULAR_SEASON_PLACE, startsAt: game.startsAt, startsAtPrecision: game.startsAtPrecision, endsAt: game.startsAt, endsAtPrecision: game.startsAtPrecision, teams: game.teams, gameIds: [game.providerGameId] }));
}

/**
 * A Season's provider events with regular-season plays added to its slate: to the Season's own
 * slate where the provider lists one, or as a slate of their own where it lists none (a regular
 * season played before any postseason game is scheduled). Unchanged with no play.
 */
export function withRegularSeasonPlays(events: readonly SlateEvent[], providerSeasonId: string, plays: readonly ProviderSlotPlay[]): SlateEvent[] {
  if (plays.length === 0) return [...events];
  const slate = events.find((event) => event.idKind === ProviderEventIdKind.SEASON_SLATE && event.externalId === providerSeasonId);
  if (slate !== undefined) return events.map((event) => (event === slate ? { ...event, providerSlots: [...event.providerSlots, ...plays] } : event));
  const times = plays.map((play) => play.startsAt.getTime());
  return [...events, {
    externalId: providerSeasonId,
    idKind: ProviderEventIdKind.SEASON_SLATE,
    name: null,
    venue: null,
    location: null,
    startDate: new Date(Math.min(...times)),
    end: latestStart(plays.map((play) => ({ at: play.endsAt, precision: play.endsAtPrecision }))),
    providerSlots: [...plays],
  }];
}
