/**
 * What the root admin's Upcoming starts read takes from the model (#3065, epic #3063): the synced
 * Season slots and Games whose posted start falls in the watch window, and every one holding an
 * open start finding at any age. One read, a fixed few statements however many rows there are.
 */

import type { EventName, StartFindingGame, MatchStatus, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, SlotKind, Sport, SportEventStatus, StartPrecision, LockTime } from '../domain';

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
  /** Its Match's sides in side order; a side's participant is null while its seat is not filled. */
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

export interface UpcomingStartsReader {
  /**
   * Every synced slot whose posted start is in [from, to], or that holds an open start finding, or
   * one of whose Games' kickoff is in [from, to] or holds one; by posted start, undated last.
   *
   * Due: a root admin watches each posted start from 12 hours ago to 48 hours ahead, before and as picks lock.
   * Whether a row has started is never decided here: its state is the domain's (`startWatchStateOf`).
   *
   * Cases:
   * - in-window: a slot whose posted start, or one of whose Games' kickoff, is in the window, with those Games
   * - finding-held: a slot or Game holding an open start finding, whatever its start
   */
  findUpcomingStarts(input: { from: Date; to: Date }): Promise<UpcomingStartSlotView[]>;
  /**
   * The placed Games each start finding may fill a kickoff for (#3497), by finding id, in a fixed
   * few statements however many findings: a GAME_KICKOFF_MISSING finding's own Game, found by its
   * league's events provider's id for it on its event, and every Game a START_TIME_MISSING slot's
   * event places in it. Which one the entry fills, and whether it can be filled now, is the
   * domain's (`kickoffGameOfStartFinding`, `gameKickoffEnterable`). A Game moved to another is left out.
   *
   * Cases:
   * - game-finding: the Game the finding's provider id names on its event, none when no Game holds it
   * - slot-finding: every Game placed in the slot, none while no event plays it or none is placed
   * - other-kind: a finding of any other kind is not answered
   */
  findStartFindingGames(findings: readonly StartFindingSubject[]): Promise<ReadonlyMap<string, StartFindingGameView[]>>;
}
