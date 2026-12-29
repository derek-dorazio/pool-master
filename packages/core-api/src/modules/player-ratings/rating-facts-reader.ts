/**
 * What a sport league's players are rated by (#2028). The league, its Seasons, slots, teams and
 * positions are the sport catalog's; the rating profile's numbers the platform's; the Games, and the
 * side each player's box score is on, the events'; the scores the player scores'; the stored ratings
 * the participants'; and which weeks the feed places by calendar the provider data's. This joins
 * them. Each read is a fixed few statements, however many teams, players and Games.
 */

import type {
  CompletedSlotGame,
  GamePlayerScoreRepository,
  GamePlayerStatRepository,
  PlatformRatingProfileRepository,
  PlayerRatingRepository,
  ProviderDefinitionMappingRepository,
  RatingGameScores,
  RatingPlayerSide,
  SlotPlayReader,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
} from '@poolmaster/shared/db';
import { ProviderSyncKind, syncProviderOf, type CalendarWeek, type ProviderCode, type ProviderSyncStart, type RatingProfileNumbers } from '@poolmaster/shared/domain';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/** A league as the rating job reads it. */
export interface RatingLeague {
  sportLeagueId: string;
  /** Its current Season; null for a league with none. */
  currentSeasonId: string | null;
  /** Its rating profile; null for a league never rated. */
  ratingProfile: RatingProfileNumbers | null;
  /** The composite a player's Game is valued by; null for a league with no player stats. */
  platformScoringProfileId: string | null;
}

/** The provider a league's box scores come from (#2029), and what starts its syncs (#3393). */
export interface BoxScoreProvider {
  providerCode: ProviderCode;
  syncStart: ProviderSyncStart;
}

/** One roster row of the current Season, with its position's baseline. */
export interface RatingRosterRow {
  rosterRowId: string;
  participantId: string;
  teamId: string;
  baselineRating: number;
  /** As stored now, so only a changed rating is written. */
  rating: number | null;
  ratingAsOfSeasonSlotId: string | null;
}

/** A completed Game of a completed, non-test Season slot, with the teams that played it. */
export interface RatingWindowGame {
  sportEventRoundMatchGameId: string;
  sportEventId: string;
  sides: ReadonlyArray<{ sportEventRoundMatchSideId: string; teamId: string }>;
}

/** A league's window Games, newest first, and the side of every player who has stat rows in them. */
export interface RatingWindowHistory {
  games: RatingWindowGame[];
  playerSides: RatingPlayerSide[];
}

/**
 * A Season slot of the current or the previous Season that the league's selected provider mapping
 * matches by calendar week (#2142), not yet completed or cancelled: where a rating window can still
 * find Games (#2030, 26.4).
 */
export interface RatingWeekSlot {
  seasonSlotId: string;
  sportLeagueSeasonId: string;
  /** Its week by the one global calendar-week rule (`calendarWeek`), from its competition's first game. */
  week: CalendarWeek;
  /**
   * The event on it, and whether any Game of it is placed there (26.4d): the events sync makes an
   * event for a slot with none, then reads the event's field (its Games) and its scores. Null while
   * the slot has no event.
   */
  event: { sportEventId: string; hasGames: boolean } | null;
}

/** What `PlayerRatingService` reads. */
export type RatingFacts = Pick<
  RatingFactsReader,
  'findLeague' | 'findBoxScoreProvider' | 'findAsOfSeasonSlotId' | 'findRosterRows' | 'findWindowGames' | 'findUnfilledWeekSlots' | 'findGameScores'
>;

export interface RatingFactsReaderDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findRatingSettings' | 'findRatedPositions' | 'findMappingsSyncing'>;
  leagueSyncs: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findLatestCompletedSlotId' | 'findRatingWindowSlots' | 'findOpenWeekSlots' | 'findTeamsOfSeason'>;
  profiles: Pick<PlatformRatingProfileRepository, 'findNumbers'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findPlacedByCalendarWeek'>;
  ratings: Pick<PlayerRatingRepository, 'findStoredRatings'>;
  slotPlays: Pick<SlotPlayReader, 'findCompletedGames' | 'findPlacedSlots'>;
  stats: Pick<GamePlayerStatRepository, 'findPlayerSides'>;
  scores: Pick<GamePlayerScoreRepository, 'findScoresUnder'>;
}

export class RatingFactsReader {
  constructor(private readonly deps: RatingFactsReaderDeps) {}

  /** The league's rating settings; null for no such league. Two reads. Called by: `PlayerRatingService`. */
  async findLeague(sportLeagueId: string): Promise<RatingLeague | null> {
    const settings = await this.deps.sportLeagues.findRatingSettings(sportLeagueId);
    if (settings === null) return null;
    const { currentSeasonId, platformScoringProfileId, platformRatingProfileId } = settings;
    return { sportLeagueId, currentSeasonId, platformScoringProfileId, ratingProfile: platformRatingProfileId === null ? null : await this.deps.profiles.findNumbers(platformRatingProfileId) };
  }

  /**
   * The provider the league's box score sync reads (#3288), which a missing history is read from;
   * null for a league no provider sends box scores. Called by: `PlayerRatingService.rateLeague`, only
   * once a team's history is missing.
   */
  async findBoxScoreProvider(sportLeagueId: string): Promise<BoxScoreProvider | null> {
    const league = await this.deps.leagueSyncs.findSyncProvidersOf(sportLeagueId);
    const mapping = league === null ? null : syncProviderOf(league, ProviderSyncKind.BOX_SCORES);
    return mapping === null ? null : { providerCode: mapping.providerCode, syncStart: mapping.providerSyncStart };
  }

  /** The league's latest COMPLETED Season slot that is not test data; null before any. Called by: `PlayerRatingService.rateLeague`. */
  async findAsOfSeasonSlotId(sportLeagueId: string): Promise<string | null> {
    return this.deps.seasons.findLatestCompletedSlotId(sportLeagueId);
  }

  /** The Season's roster rows at a position a field picks (#3715), with their positions' baselines. Three reads. Called by: `PlayerRatingService`. */
  async findRosterRows(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingRosterRow[]> {
    const [baselines, teams] = await Promise.all([this.deps.sportLeagues.findRatedPositions(sportLeagueId), this.deps.seasons.findTeamsOfSeason(sportLeagueSeasonId)]);
    const stored = await this.deps.ratings.findStoredRatings(sportLeagueSeasonId, [...baselines.keys()]);
    return stored.map(({ positionId, seasonTeamId, ...row }) => ({ ...row, teamId: named(teams, seasonTeamId, 'Season team'), baselineRating: named(baselines, positionId, 'position') }));
  }

  /**
   * The league's completed Games in its COMPLETED, non-test Season slots of the Season and the one
   * before it, newest first, each with its sides, and the side of each player's stat rows in each of
   * them (one per player and Game): a window reaches across one Season boundary and no further,
   * which bounds the read. Four reads. Called by: `PlayerRatingService`.
   */
  async findWindowGames(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWindowHistory> {
    const slots = await this.deps.seasons.findRatingWindowSlots(sportLeagueId, sportLeagueSeasonId);
    const slotIds = slots.map((slot) => slot.seasonSlotId);
    const [games, playerSides] = await Promise.all([this.deps.slotPlays.findCompletedGames(slotIds), this.deps.stats.findPlayerSides(sportLeagueId, slotIds)]);
    const startOf = new Map(slots.map(({ seasonSlotId, startsAt }) => [seasonSlotId, startsAt] as const));
    return {
      games: [...games].sort((left, right) => newestFirst(startOf, left, right)).map(({ sportEventRoundMatchGameId, sportEventId, sides }) => ({
        sportEventRoundMatchGameId,
        sportEventId,
        sides: sides.map(({ sportEventRoundMatchSideId, participantId }) => ({ sportEventRoundMatchSideId, teamId: participantId })),
      })),
      playerSides,
    };
  }

  /**
   * The league's non-test Season slots of the Season and the one before it (the Seasons
   * `findWindowGames` reads) that its events sync's mapping matches by CALENDAR_WEEK, once their
   * competition's first game is read, still SCHEDULED or IN_PROGRESS (a COMPLETED slot's Games are
   * in the windows already, and a CANCELLED one has none), each with its rule week and its event.
   * Five reads, however many. Called by: `PlayerRatingService.windowSlotsNeeded`.
   */
  async findUnfilledWeekSlots(sportLeagueId: string, sportLeagueSeasonId: string): Promise<RatingWeekSlot[]> {
    // A week slot is placed by the mapping the events sync reads (#3288).
    const mapping = (await this.deps.sportLeagues.findMappingsSyncing([sportLeagueId], ProviderSyncKind.EVENTS)).get(sportLeagueId);
    if (mapping === undefined) return [];
    const definitionIds = await this.deps.definitionMappings.findPlacedByCalendarWeek(mapping.id);
    const slots = await this.deps.seasons.findOpenWeekSlots(sportLeagueId, sportLeagueSeasonId, definitionIds);
    const placed = await this.deps.slotPlays.findPlacedSlots(slots.map((slot) => slot.seasonSlotId));
    return slots.map((slot) => {
      const play = placed.get(slot.seasonSlotId);
      return { ...slot, event: play === undefined ? null : { sportEventId: play.sportEventId, hasGames: play.hasPlacedGames } };
    });
  }

  /** Which of the Games have score rows under the composite, and the scores. One read. Called by: `PlayerRatingService`. */
  async findGameScores(sportEventRoundMatchGameIds: readonly string[], platformScoringProfileId: string): Promise<RatingGameScores> {
    return this.deps.scores.findScoresUnder(platformScoringProfileId, sportEventRoundMatchGameIds);
  }
}

/** The row a roster row's foreign key names: the key says there is one. */
function named<Value>(rows: ReadonlyMap<string, Value>, id: string, what: string): Value {
  const row = rows.get(id);
  if (row === undefined) throw new Error(`No ${what} ${id}, which a roster row names`);
  return row;
}

/**
 * Newest first: by the slot's start, then the Game's kickoff (#2947), its Match's (`gameKickoffOf`),
 * each with an unknown one last, and a series' later Games after its Game 1; a full tie by id, so a
 * window never depends on read order. Slots that start together are told apart by their Games'
 * kickoffs, never by their ids. Game 1's own column is never read: a seated bracket leaves it null
 * and a moved kickoff leaves it stale.
 */
function newestFirst(startOf: ReadonlyMap<string, Date | null>, left: CompletedSlotGame, right: CompletedSlotGame): number {
  return latestFirst(startOf.get(left.seasonSlotId) ?? null, startOf.get(right.seasonSlotId) ?? null)
    || latestFirst(left.matchKickoff, right.matchKickoff)
    || right.gameNumber - left.gameNumber
    || (left.sportEventRoundMatchGameId < right.sportEventRoundMatchGameId ? -1 : 1);
}

/** The later time first, and an unknown one last. */
function latestFirst(left: Date | null, right: Date | null): number {
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return right.getTime() - left.getTime();
}
