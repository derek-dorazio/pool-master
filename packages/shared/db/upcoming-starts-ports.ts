/**
 * What the root admin's Upcoming starts read takes from the model (#3065, epic #3063): the synced
 * Season slots and Games whose posted start falls in the watch window, and every one holding an
 * open start finding at any age. `UpcomingStartsReader` (the ingestion module) joins the owners' answers.
 */

import type { EventName, HomeAway, StartFindingGame, MatchStatus, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, SlotKind, Sport, SportEventStatus, StartPrecision, LockTime } from '../domain';

/** An open start finding (`START_FINDING_KINDS`) a row holds. */
export interface UpcomingStartFindingView {
  id: string;
  kind: ProviderSyncFindingKind;
  /** Its status as read, which a waive is made from (#3022). */
  status: ProviderSyncFindingStatus;
}

/** A placed Game of a slot on Upcoming starts. */
export interface UpcomingStartGameView {
  id: string;
  matchNumber: number;
  gameNumber: number;
  /** Its kickoff, read by `gameKickoffOf`; null when the feed sent none. */
  kickoff: Date | null;
  /** How precise the kickoff is, as the feed sent it (#3068): DATE is a day with its time missing; null with no kickoff. */
  kickoffPrecision: StartPrecision | null;
  /** The feed's status. */
  status: MatchStatus;
  /** When its picks close (#3080): Poolmaster's lock, apart from its kickoff; null while it has none. */
  lock: LockTime | null;
  /** Neither side is at home (`gameScheduleNaming`). */
  isNeutralSite: boolean;
  /** Its Match's sides in the order a schedule names them (`gameScheduleNaming`); a side's participant is null while its seat is not filled. */
  sides: ReadonlyArray<{ sideNumber: number; participantName: string | null }>;
  openFindings: readonly UpcomingStartFindingView[];
  /** Its event. */
  sportEventId: string;
}

/** A synced Season slot on Upcoming starts, with its Games that are on it. */
export interface UpcomingStartSlotView {
  seasonSlotId: string;
  /** Its sport league, with its sport's URL segment, which a link to one of its events names the sport by. */
  sportLeague: { id: string; name: string; sport: Sport; sportUrlSegment: string; timeZone: string };
  /** The slot's proper name or a test slot's label; null where screens use the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
  startsAt: Date | null;
  /** How precise `startsAt` is (#3097): a DATE start is a missing time (START_MISSING); null exactly when `startsAt` is. */
  startsAtPrecision: StartPrecision | null;
  status: SeasonSlotStatus;
  /** When its entries close (#3080): Poolmaster's lock, apart from its posted start; null while it has none. */
  lock: LockTime | null;
  /** The event playing it; null while no event plays it yet. */
  event: { id: string; name: EventName; status: SportEventStatus } | null;
  /** Its league's selected provider places it by date window, so a root admin sets its window. */
  placedByWindow: boolean;
  /** Its league's selected provider places it by confirmed games. */
  placedByConfirmedGames: boolean;
  /** A contest open or live covers it. */
  covered: boolean;
  openFindings: readonly UpcomingStartFindingView[];
  /** Its Games whose kickoff is in the window or that hold an open start finding, by kickoff. */
  games: readonly UpcomingStartGameView[];
}

/** A start finding as the kickoff entry offer asks after its Game (#3497). */
export interface StartFindingSubject {
  id: string;
  kind: ProviderSyncFindingKind;
  sportLeagueId: string;
  sportEventId: string | null;
  seasonSlotId: string | null;
  /** A Game finding's provider id for its Game (#3064). */
  providerValue: string | null;
}

/** A placed Game a start finding may fill a kickoff for (#3497), with what the offer rule reads. */
export interface StartFindingGameView extends StartFindingGame {
  sportEventId: string;
  /** The feed's status. */
  status: MatchStatus;
  /** Its event's status. */
  eventStatus: SportEventStatus;
}

/** A start finding as it is open now. */
export interface OpenStartFinding extends StartFindingSubject {
  status: ProviderSyncFindingStatus;
}

/** A Game as a start finding names it (#3064, #3288): a provider mapping's id for it, on its event. */
export interface NamedStartGame {
  sportEventId: string;
  sportLeagueProviderMappingId: string;
  externalId: string;
}

/** What the watch over posted starts reads of a placed Game. */
interface StartGame extends StartFindingGame {
  sportEventId: string;
  /** The feed's status. */
  status: MatchStatus;
  /** Each provider mapping's id for it. */
  namedBy: ReadonlyArray<Omit<NamedStartGame, 'sportEventId'>>;
}

/** A placed Game a start finding may name, with the Season slot and the status of its event. */
export interface StartGameRow extends StartGame {
  seasonSlotId: string;
  eventStatus: SportEventStatus;
}

/** A Game on Upcoming starts, its sides by the participant on each and where it plays the Game. */
export interface WatchedGame extends StartGame {
  lock: LockTime | null;
  isNeutralSite: boolean;
  /** In side order; the participant is null while a side's seat is not filled. */
  sides: Array<{ sideNumber: number; participantId: string | null; homeAway: HomeAway }>;
}

/** The event on a Season slot, with its Games on Upcoming starts. */
export interface WatchedSlotEvent {
  id: string;
  /** Its stored name; null for a week event, named by its week (`EventNameReader.namesOf`). */
  name: string | null;
  status: SportEventStatus;
  games: WatchedGame[];
}

/** A synced Season slot on Upcoming starts, as the sport catalog holds it. */
export interface WatchedSeasonSlot extends Pick<UpcomingStartSlotView, 'sportLeague' | 'name' | 'slotKind' | 'weekNumber' | 'startsAt' | 'startsAtPrecision' | 'status' | 'lock'> {
  id: string;
  slotDefinitionId: string;
}

/**
 * The events and Games the watch over posted starts reads (#3065, #3497). Only a Game an event of
 * a synced league places is watched: one moved to another Game and a test event's are left out.
 */
export interface StartWatchGameReader {
  /**
   * The Season slots these named Games are in, each once. One read; none for none named.
   * Called by: `UpcomingStartsReader`, so a slot of a Game holding a finding shows at any age.
   * Don't use for: the Games themselves (`findNamedGames`).
   */
  findSlotsOfNamedGames(named: readonly NamedStartGame[]): Promise<string[]>;
  /**
   * The event on each of these Season slots, by slot id, with its Games kicking off in the window
   * or named here; a slot with no event is left out. One read; none for no slots.
   * Called by: `UpcomingStartsReader`, for the slots Upcoming starts lists.
   * Don't use for: every Game a slot holds (`findPlacedGames`).
   */
  findWatchedEvents(seasonSlotIds: readonly string[], window: { from: Date; to: Date }, named: readonly NamedStartGame[]): Promise<ReadonlyMap<string, WatchedSlotEvent>>;
  /**
   * The Games these names name; a name no Game holds has none. One read; none for none named.
   * Called by: `UpcomingStartsReader`, for the Game a missing kickoff's entry may fill.
   * Don't use for: a slot's Games (`findPlacedGames`).
   */
  findNamedGames(named: readonly NamedStartGame[]): Promise<StartGameRow[]>;
  /**
   * Every Game placed in these Season slots. One read; none for no slots.
   * Called by: `UpcomingStartsReader`, for the Games a slot's missing start may be filled from.
   * Don't use for: the Games Upcoming starts lists (`findWatchedEvents`).
   */
  findPlacedGames(seasonSlotIds: readonly string[]): Promise<StartGameRow[]>;
}
