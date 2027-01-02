/**
 * Domain types for the cross-sport catalog and event core (#235): who competes in
 * which sport league, the calendar, and each participant's round-by-round and
 * running state within an event. Each mirrors its `schema.prisma` model; sport
 * particulars live in sport extension rows and are not part of these types.
 */

import { ProviderSyncKind } from '@poolmaster/contract';
import type { ScoringFamily, ProviderCode, ProviderSyncStart, HomeAway, MatchEnding, MatchSideOutcome, MatchStatus, PeriodKind, ParticipantType, PricingProfile, ParticipantStandingStatus, GameSideStatus, SeasonSlotStatus, SeriesFormat, SlotKind, SlotPairing, SportLeagueNoun, ValuationSource, StartPrecision } from '@poolmaster/contract';
import type { DomainEntity } from './types';
import type { ProviderLeagueWithProvider } from './provider-settings';
import type { SlotOwnGroups, SlotTierLayout, SlotTierSettings } from './tier-profiles';
import type { SlotKindDefinition } from './slot-kind-definition';
import type { SlotPeriods } from './slot-periods';

/**
 * A sport league's link to one provider's league (#1997), with the names the screens show. A
 * league may be mapped to more than one provider; its `syncProviders` say which each sync kind reads.
 */
export interface SportLeagueProviderMapping {
  id: string;
  providerLeagueId: string;
  /** The provider's own code for its league (`nfl`). */
  providerLeagueCode: string;
  providerLeagueName: string;
  providerCode: ProviderCode;
  providerName: string;
  /** The provider's row (`Provider.id`), which findings and mapping rows name; never sent to the web. */
  providerRowId: string;
  /** Whether the provider is switched on, as the mapping's own read found its row (#3383). */
  providerIsEnabled: boolean;
  /** Whether the provider's plan includes player stats, as the mapping's own read found its row (#3383). */
  providerHasPlayerStats: boolean;
  /** Whether its provider league lists the league's players, as the mapping's own read found its row (#3878). */
  providerLeagueListsPlayers: boolean;
  /**
   * What starts the provider's syncs, as the mapping's own read found its row (#3393): only a
   * provider the clock starts has syncs queued by the app itself; one that starts on load syncs
   * when a document is loaded.
   */
  providerSyncStart: ProviderSyncStart;
  /**
   * How long after a Game is final the provider league still corrects it, in hours (#2357): the
   * window a sync of this mapping keeps reading a final Game's box score or an event's scores in.
   */
  providerLeagueStatCorrectionHours: number;
}

/** A provider league as a sport league's mapping to it is read (`SportLeagueProviderMapping`), with its provider's columns: all of the mapping but its own id. */
export type MappedProviderLeague = Omit<SportLeagueProviderMapping, 'id'>;

/**
 * A sport league's provider mapping as a read of its provider needs it (#3383): with the provider
 * league and provider rows the mapping's own read joined, which every provider call is handed.
 */
export interface SportLeagueFeedMapping extends SportLeagueProviderMapping {
  providerLeague: ProviderLeagueWithProvider;
}

/** A provider league read whole with its provider, as a mapping to it is read. */
export function mappedProviderLeagueOf({ provider, league }: ProviderLeagueWithProvider): MappedProviderLeague {
  return {
    providerLeagueId: league.id,
    providerLeagueCode: league.code,
    providerLeagueName: league.name,
    providerCode: provider.code,
    providerName: provider.name,
    providerRowId: provider.id,
    providerIsEnabled: provider.isEnabled,
    providerSyncStart: provider.syncStart,
    providerHasPlayerStats: provider.hasPlayerStats,
    providerLeagueListsPlayers: league.listsPlayers,
    providerLeagueStatCorrectionHours: league.statCorrectionHours,
  };
}

/**
 * One sync kind of a sport league and the provider mapping it reads (#3288): a row of
 * `SportLeagueSyncProvider`. One per kind synced; a kind with none is not synced.
 */
export interface SportLeagueSyncKindProvider<Mapping = SportLeagueProviderMapping> {
  syncKind: ProviderSyncKind;
  mapping: Mapping;
}

/**
 * The provider mapping a sport league's sync of `kind` reads (#3288); null when that kind is not
 * synced. The one way any code learns a kind's provider: a reader inside a sync asks for the job's
 * own kind, and a reader outside one for the kind whose sync writes the fact it reads.
 */
export function syncProviderOf<Mapping>(
  league: { syncProviders: readonly SportLeagueSyncKindProvider<Mapping>[] },
  kind: ProviderSyncKind,
): Mapping | null {
  return league.syncProviders.find((row) => row.syncKind === kind)?.mapping ?? null;
}

/**
 * Whether an event takes a sync its league runs (#3290; the 12-17 decision on #3260): a real event
 * every one, a test event only one whose provider names our own keys (`Provider.namesOurKeys`),
 * which loads it as documents, and only when such a provider can name it: one made by hand takes none.
 */
export function eventTakesSync(provider: { namesOurKeys: boolean }, event: { isTestData: boolean; namedAtOurKeys: boolean }): boolean {
  return !event.isTestData || (event.namedAtOurKeys && provider.namesOurKeys);
}

/**
 * Whether a sport league may be switched on (#3303): its events sync has a provider. The one rule
 * the switch-on refusal (SPORT_LEAGUE_NOT_SYNCED) and the setup checks read both ask.
 */
export function hasSwitchOnProvider(league: { syncProviders: readonly SportLeagueSyncKindProvider<unknown>[] }): boolean {
  return syncProviderOf(league, ProviderSyncKind.EVENTS) !== null;
}

/**
 * Each provider mapping one of a sport league's sync kinds reads, once each, by kind order of its
 * first kind (#3288): for a reader that asks which providers a league is synced from at all (a
 * provider's rate limit or webhook secret touches every kind it serves), never which kind reads one.
 */
export function syncMappingsOf<Mapping extends { id: string }>(league: { syncProviders: readonly SportLeagueSyncKindProvider<Mapping>[] }): Mapping[] {
  const byId = new Map<string, Mapping>();
  for (const row of league.syncProviders) if (!byId.has(row.mapping.id)) byId.set(row.mapping.id, row.mapping);
  return [...byId.values()];
}

/**
 * What a provider league's mapping can sync for a sport league (#3288), as the league's own rows
 * state it: whether the mapping names a position code, and whether the league offers a contest
 * picking players.
 */
export interface SyncKindOffer {
  namesPositions: boolean;
  offersPlayerPicks: boolean;
}

/**
 * The sync kinds a provider league offers a sport league (#3288): its events, fields and scores
 * always; its roster where the mapping names a position code; its box scores where the league
 * offers a contest picking players. In `ProviderSyncKind` order. The one rule the Syncs rows and
 * the choice of a provider for every kind it offers both read.
 */
export function syncKindsOffered(offer: SyncKindOffer): ProviderSyncKind[] {
  return Object.values(ProviderSyncKind).filter((kind) => {
    if (kind === ProviderSyncKind.ROSTER) return offer.namesPositions;
    if (kind === ProviderSyncKind.BOX_SCORES) return offer.offersPlayerPicks;
    return true;
  });
}

/**
 * A real-world league, tour or conference within a sport — the PGA Tour, the NBA. Never the product's
 * League. Its own row; the provider each of its syncs reads is `SportLeagueSyncProviders`.
 */
export interface SportLeague extends DomainEntity {
  sportId: string;
  name: string;
  /** Its name in addresses within its sport (#2042): `?league=wnba`. Stored, never built from the name. */
  urlSegment: string;
  /**
   * Its current Season (#2003): recomputed once a day by `currentSeasonOf`, never set by hand.
   * Null only for a league no migration has given a Season.
   */
  currentSeasonId: string | null;
  /** The IANA time zone its calendar weeks break in (#2003). Set by migration. */
  timeZone: string;
  isActive: boolean;
  /**
   * How many days before its start a synced DRAFT event is released on its own once every ready
   * check passes (#1823); null releases only by hand. 1 to 30, 7 for a new league.
   */
  autoReleaseDaysBeforeStart: number | null;
  /**
   * The tier profile a new event of the league starts with and is auto-tiered by (#1844).
   * Every league names one.
   */
  platformTierProfileId: string;
  /**
   * The pricing profile its events' fields are priced with after a sync (#1844). What that profile
   * is: its `PricingProfileDefinition`. Every league names one.
   */
  pricingProfile: PricingProfile;
  /**
   * The scoring profile its players' Games are scored by (#2027): the composite a contest of the
   * league counts. Null for a league whose events have no player stats.
   */
  platformScoringProfileId: string | null;
  /**
   * The rating profile its players are rated by (#2028), which player tiers and prices order by.
   * Null for a league whose players are never rated.
   */
  platformRatingProfileId: string | null;
  /** The lock profile its lock times follow (#3077, #3080): every league names one. */
  platformLockProfileId: string;
  /**
   * The tier profile its events' player tier sets are laid out by (#2030): a Clutch Card's stars,
   * in rating order. Null for a league that offers no contest picking players from a tier set.
   */
  playerPlatformTierProfileId: string | null;
  /**
   * What screens call it, when not what its sport calls a sport league (#834: the NCAA's tennis
   * championships are leagues, not tours); null takes the sport's. Read through
   * `sportLeagueNounOf`. Reference data, set where the league is seeded.
   */
  noun: SportLeagueNoun | null;
  /**
   * Where it sits among its sport's leagues wherever they are listed together: the major
   * professional leagues first, then the NCAA's. Lower comes first; null comes after every
   * ordered league. Reference data, set where the league is seeded.
   */
  displayOrder: number | null;
  /**
   * Who competes and how its events are scored (#2001): the league is the one home of both.
   * Read through `eventSportDefinition`. Reference data, set where the league is seeded.
   */
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
}

/**
 * A sport league as its syncs read it (#3981): which provider mapping each synced kind reads, with
 * what a sync names, dates and picks its Season by. Read by the syncs, the checks of how a league is
 * fed, and the root admin screens that show or change it.
 *
 * Don't use for: a league's name on a screen or in an email, or its settings (`SportLeague`).
 */
export interface SportLeagueSyncProviders extends Pick<SportLeague, 'id' | 'sportId' | 'name' | 'currentSeasonId' | 'timeZone' | 'isActive'> {
  /**
   * The provider mapping each synced kind reads (#3288; domain-model-concepts §1 *The sync owns
   * events*): read through `syncProviderOf`. None: the league is not synced.
   */
  syncProviders: readonly SportLeagueSyncKindProvider[];
}

/**
 * The Season slot a round is played in (#2006), as every reader of the round needs it: what it is
 * called and what kind of slot it is (the final is the slot kind FINAL, never the last round), and
 * how its matches are played.
 */
export interface SportEventRoundSlot {
  seasonSlotId: string;
  /** The slot definition the Season slot plays: what a contest template lists, and so what a contest covers (#2014). */
  slotDefinitionId: string;
  /** The definition's proper name; null when screens show the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  /** What the slot's kind is, attached by the adapter (#4515). */
  kindDefinition: SlotKindDefinition;
  /** A WEEK slot's week number; null for every other kind. */
  weekNumber: number | null;
  /** How many games a match of the slot is played over, copied to the Season slot from its definition. */
  seriesGames: number;
  /**
   * How a match of more than one Game is won (#3839), copied to the Season slot from its
   * definition: the Games won of a best-of series, or the goals over the legs of a tie. Read
   * through `seriesScoresOf`, the one count of both.
   */
  seriesFormat: SeriesFormat;
  /** Whether the slot's matches are set by fixed links or reseeded. */
  pairing: SlotPairing;
  /**
   * Whether a game of the slot can finish level (#2043), read from its definition: a level final
   * score is then a tie; where it cannot, only a shoot-out decides a level score (#2046).
   */
  canEndTied: boolean;
  /** Whether the slot's games are played at a neutral site (#2154), read from its definition: each Game of it takes it. */
  isNeutralSite: boolean;
  /** Whether a squares pool can be played on the slot's Games (#2050), read from its definition. */
  squaresEligible: boolean;
  /** What a game of the slot is played in (#2047), from its definition; null for a game kept by no period. */
  periods: SlotPeriods | null;
  /**
   * The match whose Game is the slot's tiebreaker game (#2048): the one Game whose combined score
   * every contest covering the slot guesses. Null until the slot has a scheduled Game.
   */
  tiebreakerMatchId: string | null;
}

/** What a match reads of its round's slot (#2006): its label's facts and its kind. */

/** A scheduled sub-period of an event — a golf round, a match day — played in one of its slots. */
export interface SportEventRound extends DomainEntity {
  sportEventId: string;
  roundNumber: number;
  scheduledDate: Date;
  scheduledEndAt: Date | null;
  slot: SportEventRoundSlot;
}

/**
 * A participant's running standing within an event whose rounds are FIELD matches (#2008).
 * `position` is the cross-sport rank key and is direction-free: 1 is best in every sport.
 */
export interface SportEventParticipantStanding extends DomainEntity {
  sportEventParticipantId: string;
  position: number | null;
  displayPosition: string | null;
  status: ParticipantStandingStatus;
  asOf: Date | null;
  /** The event total it was ranked on (a golfer's strokes); null where the family keeps none. */
  total: number | null;
  /** The event total against par, as the feed sends it; null where the family has no par. */
  scoreToPar: number | null;
}

/**
 * A pick tier of an event slot's team tier set (#2044): a set is built for each event slot a
 * template lists as a starting point. Cross-sport: nothing here is golf.
 */
export interface SportEventSlotTier extends DomainEntity {
  sportEventSlotId: string;
  tierKey: string;
  /** 1 is the top tier; its words are `tierLabel(tierNumber)` (#2047). */
  tierNumber: number;
}

/**
 * A field row's tier placement in one event slot's set (#2044), and what its prices there were
 * ordered by: either may be null. The prices themselves are read by a contest's number of picks
 * (`SportEventSlotParticipantValuationRepository.findSlotPrices`, #4428).
 */
export interface SportEventSlotParticipantValuation extends DomainEntity {
  sportEventSlotId: string;
  sportEventParticipantId: string;
  sportEventSlotTierId: string | null;
  tierOrderIndex: number | null;
  tierAssignedSource: ValuationSource | null;
  priceAssignedSource: ValuationSource | null;
}

/**
 * An event slot as its team tier set reads it (#2044): where it is in play, and what the set was
 * last tiered and priced with.
 */
export interface SportEventTierSlot {
  /** The event slot (SportEventSlot). */
  id: string;
  sportEventId: string;
  /** The Season slot it is, and that slot's definition (which templates list). */
  seasonSlotId: string;
  slotDefinitionId: string;
  seasonSlotStatus: SeasonSlotStatus;
  /** The Season slot's lock (#3078): its set is fixed once it passes. Null while it has none. */
  locksAt: Date | null;
  /**
   * Whether the slot holds a tier set (`eventSlotSets`): a contest of a tiered or budget template may start there,
   * or it is the event's first slot and none lists any. A slot holding none has no tiers or prices.
   */
  holdsTierSet: boolean;
  /**
   * Whether it is its event's tier-set slot (`eventSlotSets`), the first holding a set: the one
   * released with the event, so built while the event is a draft.
   */
  isTierSetSlot: boolean;
  /**
   * Whether the slot holds a player tier set (#2030, `choosePlayerSetSlots`): a contest of a
   * template that picks players from one may start there. Built once the slot before it completes.
   */
  holdsPlayerSet: boolean;
  /** What the slot keeps of how its set was last auto-tiered; null until it first is. The layout shown is `SportEventShownTierSlot`'s. */
  tierSettings: SlotTierSettings | null;
  /** The slot's own tier size and last-tier rule, where a root admin gave it them (#3289); null while it follows its league's tier profile (`slotLayoutOf`). */
  ownGroups: SlotOwnGroups | null;
  /** The budget the set's prices were last worked out from, and the cap of a contest picking from it; null until it is priced. */
  salaryCap: number | null;
}

/** An event slot as the event's summary shows its set: with the layout it was last auto-tiered with, from its tier profile; null until it first is. */
export type SportEventShownTierSlot = Omit<SportEventTierSlot, 'tierSettings' | 'ownGroups'> & { tierLayout: SlotTierLayout | null };

/**
 * An event slot as the choice of the set a contest picks from reads it (#3988): which slot it is,
 * which sets it holds, and the salary cap its prices were worked out from. `SportEventTierSlot`
 * adds how the set was tiered and what its lock rule reads.
 */
export type SportEventPickSetSlot = Omit<SportEventTierSlot, 'tierSettings' | 'ownGroups' | 'seasonSlotStatus' | 'locksAt'>;

/** The event slot whose set a contest picks from (#2044), with the salary cap its prices were worked out from. */
export type ContestSetSlot = Pick<SportEventTierSlot, 'id' | 'sportEventId' | 'seasonSlotId' | 'salaryCap'>;

// --- Matches (#698) -----------------------------------------------------------
// Core event data, beside the round schedule: one game of one round, two sides and a result.

/**
 * One game or match of an event, played in one of its rounds, as its shape (#3953, #3964): its
 * round, slot, place, status, links, seed group and sides, with no Game. In a knockout bracket it
 * is also a bracket slot: `advancesToMatchId` and `advancesToSideNumber` name the match and side
 * its winner moves on to (null for the final). Its two `sides` (#2046) are in side-number order,
 * each a field row or empty until it is decided (a later-round slot waiting on its feeder match).
 *
 * A match is read at one of three depths, each its own type, so code can only read what it asked
 * for (`rules/architecture-rules.md` §5 *One function per question*): this shape (who plays whom,
 * and who won), its schedule (`SportEventRoundMatchSchedule`: each Game's kickoff, lock and
 * status) or its results (`SportEventRoundMatchResults`: each Game's scores). What a check of an
 * event's games reads (whether they form a bracket, play a knockout round, how many a slot has)
 * is the shape, so such a check can never read a kickoff or a score.
 *
 * Don't use for: a game time or status (take a `SportEventRoundMatchSchedule`); a score (take a
 * `SportEventRoundMatchResults`). A function that needs either says so in its parameter type.
 */
export interface SportEventRoundMatchStructure extends DomainEntity {
  sportEventId: string;
  /** The round it is played in, by number. */
  roundNumber: number;
  /** The slot its round is played in (#2006): what the round is called, and whether it is the FINAL. */
  slot: SportEventRoundSlot;
  /** Unique within its round (#2161): the match's place in the round and its display order. */
  matchNumber: number;
  scheduledDate: Date | null;
  /** How precise `scheduledDate` is, as the feed sent it (#3068); null when it is null. */
  scheduledDatePrecision: StartPrecision | null;
  /** Rolled up from the Games by the result writer. */
  status: MatchStatus;
  /**
   * How the match ended (#704): PLAYED unless it stopped early (a retirement, a walkover or a
   * default). A match without a result is PLAYED.
   */
  ending: MatchEnding;
  advancesToMatchId: string | null;
  /** The `sideNumber` of the next match's side the winner fills; set exactly with `advancesToMatchId`. */
  advancesToSideNumber: number | null;
  /**
   * The third-place match a semifinal's loser moves on to, and the side it fills (#2353), as the
   * bracket load linked them from the slot definitions; both null for every other match.
   */
  loserAdvancesToMatchId: string | null;
  loserAdvancesToSideNumber: number | null;
  /** The seed group (region, conference or draw quarter) the match is played inside; null where it is in none. */
  seedGroupId: string | null;
  /** That group's code in its competition (REGION_1); null with `seedGroupId`. */
  seedGroupCode: string | null;
  /** That group's name, read through `seedGroupNameOf`; null with `seedGroupId`. */
  seedGroupName: string | null;
  /** Side 1 then side 2 (#2046). */
  sides: readonly SportEventRoundMatchSide[];
}

/**
 * A match as its schedule (#3964): its shape and each of its Games' kickoff, lock, status and
 * where each side plays it, in game-number order. No score: the feed's placement of an event's
 * games reads this, so it can read no result.
 *
 * Don't use for: a score, or anything worked out from one (take a `SportEventRoundMatchResults`,
 * from the results reads); a check that reads no Game (take a `SportEventRoundMatchStructure`); a
 * pick window (which slots' matchups are known and its Game's lock, `EventGamesReader.slotsWithMatchupsKnown` and `gameLocks`).
 */
export interface SportEventRoundMatchSchedule extends SportEventRoundMatchStructure {
  games: readonly SportEventRoundMatchScheduledGame[];
}

/**
 * A match with its results (#3964): its shape and each of its Games with both sides' scores,
 * shoot-out and period scores, in game-number order. Only a read of one event's results, or of the
 * Games a row names, answers with it, and only it can be handed to a score helper (`matchScoreOf`,
 * `gameScoreOf`) or the wire mapper. A single game is Game 1, a best-of series one Game per game played.
 *
 * Don't use for: a parameter of code that reads only game times (take a
 * `SportEventRoundMatchSchedule`) or only the bracket (take a `SportEventRoundMatchStructure`),
 * since asking for this type makes every caller load scores.
 */
export interface SportEventRoundMatchResults extends SportEventRoundMatchStructure {
  games: readonly SportEventRoundMatchGame[];
}

/**
 * One side of a match (#2046): its fixed place, set by whoever created the match (the sync puts the
 * away team on side 1 and the home team on side 2), and the field row playing it, null until known.
 */
export interface SportEventRoundMatchSide {
  id: string;
  sideNumber: number;
  sportEventParticipantId: string | null;
  /**
   * The points spread, on side 1 only: -3.5 has side 1 favoured by 3.5, +3.5 has it getting 3.5.
   * Null until set, and always on side 2. A pick'em contest scored against the spread reads it.
   */
  spread: number | null;
  /** Rolled up from the Games by the result writer; PENDING until the match is decided. */
  outcome: MatchSideOutcome;
  /**
   * When the side's team was set in the real world (10h.2d): a game between the match's two teams
   * is its game only if it kicks off after both sides were set. Null while the side holds no team,
   * or for one set before this was stored.
   */
  teamSetAt: Date | null;
}

/**
 * One game of a match as it is scheduled (#2007, #3964): a single-game match has its Game 1, a
 * best-of series one Game per game played. Every match has its Game 1 from the moment it is
 * loaded. Its provider game ids are its provider mappings, one per provider. It holds no score:
 * a Game with its scores is a `SportEventRoundMatchGame`.
 */
export interface SportEventRoundMatchScheduledGame extends DomainEntity {
  sportEventId: string;
  sportEventRoundMatchId: string;
  /** The slot the match's round is played in, the same as the round's. */
  sportEventSlotId: string;
  /** 1 for the first game of its match; a series' games in the order they are played. */
  gameNumber: number;
  scheduledDate: Date | null;
  /** How precise `scheduledDate` is, as the feed sent it (#3068); null when it is null. */
  scheduledDatePrecision: StartPrecision | null;
  /** When picks on the Game close (#3074): its own lock, kept apart from its kickoff; null with no kickoff yet. */
  locksAt: Date | null;
  /** Neither side plays at home (#2047); its sides then say NONE for home or away. */
  isNeutralSite: boolean;
  status: MatchStatus;
  /** When the game was last written COMPLETED; null for any other status. */
  completedAt: Date | null;
  /**
   * The Game this one was moved to (#2007): a provider that moves a game to another week keeps
   * this Game, and whatever is tied to it, and plays the game at the other event's Game. Null for
   * a game that was not moved.
   */
  movedToGameId: string | null;
  /** When a provider last sent a notification about the game (#1499); null until one does. */
  lastProviderNotificationAt: Date | null;
  /**
   * Where each side plays this game, in side-number order: written with the Game when its match
   * is loaded, before any score. Empty for a Game neither side is written on yet.
   */
  sides: readonly SportEventRoundMatchGameSide[];
}

/** One side's place in one Game (#2046, #3964): at home, away, or neither at a neutral site. */
export interface SportEventRoundMatchGameSide {
  sideNumber: number;
  homeAway: HomeAway;
}

/**
 * One Game as it is scheduled, with the match it is a Game of as its shape (#4052): what a read of
 * the Games a row names answers when no score is asked. The match's other Games are not read.
 *
 * Don't use for: a Game's score (`GameResult`); a whole match's Games (`SportEventRoundMatchSchedule`).
 */
export interface NamedScheduledGame {
  match: SportEventRoundMatchStructure;
  game: SportEventRoundMatchScheduledGame;
}

/**
 * One game of a match with its result (#2046): the scheduled Game and the provider's score of
 * that game alone, as each side's result.
 */
export interface SportEventRoundMatchGame extends SportEventRoundMatchScheduledGame {
  /** Each side's result in this game, in side-number order; empty for neither side yet written. */
  sideResults: readonly SportEventRoundMatchGameSideResult[];
}

/**
 * One Game with its result and the match it is a Game of, as the match's shape (#3964): what a
 * read of the Games a row names answers with. The match's other Games are not read.
 *
 * Don't use for: a series score or anything over a match's other Games (read the event's
 * results, `SportEventRoundMatchResults`).
 */
export interface GameResult {
  match: SportEventRoundMatchStructure;
  game: SportEventRoundMatchGame;
}

/** One side's result in one Game (#2046). */
export interface SportEventRoundMatchGameSideResult {
  sportEventRoundMatchSideId: string;
  sideNumber: number;
  /** The side's score in the game, overtime included and a shoot-out never; null until it starts. */
  score: number | null;
  /** A FIELD Game's finishing place (#2008): 1 the winner, a dead heat sharing a place; null until placed. */
  position: number | null;
  /** Where the side started (a race's grid or post position); null where none was sent. */
  startPosition: number | null;
  /** The side's score against par, as the feed sends it (a golf round's to-par); null where there is no par. */
  scoreToPar: number | null;
  /** The periods the side has completed (a golfer's holes thru); the Game's full count once finished. */
  periodsCompleted: number | null;
  /** How the side's part in a FIELD Game ended; null on a head-to-head Game and while still playing. */
  status: GameSideStatus | null;
  /** The side's own points in each period, in play order; a shoot-out is one SHOOTOUT period. */
  periodScores: readonly GamePeriodScore[];
}

/** The points one side scored in one period of a game (#2046): that period's own, not a running total. */
export interface GamePeriodScore {
  kind: PeriodKind;
  periodNumber: number;
  score: number;
}

/** A Game's id at one provider (#2007): the provider's game id the Game takes its score from. */
export interface SportEventRoundMatchGameProviderMapping {
  sportEventRoundMatchGameId: string;
  providerCode: ProviderCode;
  externalId: string;
}

