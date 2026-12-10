/**
 * When a contest's entries and picks can change, and when its picks are revealed: the rules
 * behind entering, renaming, leaving, picking and submitting (ContestService and SelectionService
 * both ask them).
 *
 * A contest covers one or more events (#713), and each event is its own small workflow: its picks
 * open while the contest takes them and close at the first Game of the slots the contest covers on
 * that event (#2013), which is the event's start unless the contest covers a later slot. A slot
 * moves on when one of its Matches starts, but that update can be late, and a lineup must not
 * change after tee-off while it is, so the first game's scheduled start closes it too.
 *
 * Joining, leaving and renaming are the contest's: only while it is OPEN (#117) and before its
 * first event starts, so nobody joins a contest already being played (design Q5.6).
 *
 * A squares contest (#711) closes later than its event's start: at its one game's kickoff. `ContestCutoff` says which, and `cutoffTiming` gives every check below the timing
 * it runs on, so the checks themselves stay the same for every contest.
 *
 * A random draw closes entries early (#601): once it has dealt, nobody may enter, leave or
 * change an entry, or the deal would no longer be the one every entry was given.
 */
import type { Contest, ContestCoveredSlot, ContestRules, ContestSquaresGame, SportEventRoundMatch, SportEventRoundMatchGame, SportEventSlotDefinition } from '@poolmaster/shared/domain';
import { ContestStatus, gameKickoffOf, isMatchUnplayed, MatchFormat, MatchStatus, SeasonSlotStatus, ContestType, SportEventStatus, hasSportEventStarted, hasGameStarted, isSeasonSlotStatusStarted, isSportEventStatusFinished, isSportEventStatusStarted, hasPeriodScores, ACTIVE_LEAGUE_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { isLeagueReadOnly } from '../leagues/league-read-only';

/**
 * The timing a check runs on: an event's, or a contest's window on it. A window has no start yet
 * (null) on a later slot the sync has not scheduled, such as a playoff round waiting on the one
 * before it (#2013): it is still to start until its status moves.
 */
export type EventTiming = { status: SportEventStatus; startDate: Date | null };
/** A game's timing: its status, its kickoff, and any period scores, which only a game under way has (#772). */
type MatchTiming = Pick<SportEventRoundMatch, 'status' | 'scheduledDate' | 'games'>;
type RoundMatchTiming = MatchTiming & { id: string; roundNumber: number };
/** One Game's timing (#2050): its status, its kickoff and its period scores. */
type GameTiming = Pick<SportEventRoundMatchGame, 'id' | 'gameNumber' | 'status' | 'scheduledDate' | 'sideResults'>;
/** A match's own kickoff, which its Game 1 takes (`gameKickoffOf`). */
type MatchKickoff = Pick<SportEventRoundMatch, 'scheduledDate'>;

/**
 * Where a contest's window on an event closes (#721): at the first Game of the slots it covers on
 * that event (#2013), as for every contest, or at one Game's kickoff, for a squares contest on that
 * Game (#711). Entries, picks and the tiebreaker close, picks are revealed and the contest goes live
 * at this point.
 */
export const ContestCutoffKind = {
  FIRST_COVERED_GAME: 'FIRST_COVERED_GAME',
  GAME_START: 'GAME_START',
} as const;
export type ContestCutoffKind = (typeof ContestCutoffKind)[keyof typeof ContestCutoffKind];

/** A Season slot a contest covers, as its window reads it: its event, its status, and its first game's start. */
export type CoveredSlotTiming = Pick<ContestCoveredSlot, 'seasonSlotId' | 'sportEventId' | 'status' | 'startsAt' | 'isTestData'>;

export type ContestCutoff =
  | { kind: typeof ContestCutoffKind.FIRST_COVERED_GAME; coveredSlots: readonly CoveredSlotTiming[] }
  | { kind: typeof ContestCutoffKind.GAME_START; sportEventRoundMatchGameId: string };

/** Whether a game has moved on from being still to play (scheduled, or postponed before it began), by its status or by a period score entered for it. */
export function hasGameMovedOn(game: MatchTiming): boolean {
  return !isMatchUnplayed(game.status) || hasPeriodScores(game);
}

/**
 * A contest's cutoff, from its rules, its covered slots and, for squares, its Game: a squares
 * contest closes at its Game's kickoff, every other contest at the first Game of the slots it
 * covers. A contest not made yet covers no slot so far, so its window is its events' own.
 */
export function contestCutoff(
  rules: ContestRules | undefined,
  contest: { squaresGame?: Pick<ContestSquaresGame, 'sportEventRoundMatchGameId'>; coveredSlots?: readonly CoveredSlotTiming[] } = {},
): ContestCutoff {
  if (rules?.contestType === ContestType.SQUARES && contest.squaresGame !== undefined) {
    return { kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: contest.squaresGame.sportEventRoundMatchGameId };
  }
  return { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: contest.coveredSlots ?? [] };
}

/**
 * The timing a contest's window runs on for one event, in the shape every check below reads.
 * - At its first covered Game: the earliest posted start of the slots it covers on the event (a
 *   slot's start is its first game's), and started once that start has passed (`hasSeasonSlotStarted`,
 *   #3010), whatever the feed's status says. A later slot of an event under way is still to start,
 *   so a contest on it still takes entries and picks. A cancelled slot is left out: it
 *   neither starts the window nor gives it a start. A synced slot with no start yet is not
 *   scheduled, so it gives the window none. With no covered slot on the event, the event's own
 *   timing; a test slot (which the sync never schedules, and its results do not move) too, until
 *   the event is under way, and after that its own games and status.
 * - At a Game's kickoff: that Game's time and whether it has moved on (a cancelled Game has, so its
 *   contest closes, and so has a Game with a period score). The Game is looked up among the event's
 *   matches' Games.
 * A finished event is finished for every cutoff.
 */
export function cutoffTiming(
  cutoff: ContestCutoff,
  sportEvent: EventTiming & { id: string },
  /** The event's matches with their Season slot; a caller with none to hand passes none, and a test slot then stands on its event's timing. */
  matches: readonly (MatchKickoff & { slot: { seasonSlotId: string }; games: readonly GameTiming[] })[],
  /** The moment the window is judged at: a postponed Game's kickoff counts only while it is ahead (`gameWindow`). */
  now: Date,
): EventTiming {
  if (isSportEventStatusFinished(sportEvent.status)) {
    return sportEvent;
  }
  switch (cutoff.kind) {
    case ContestCutoffKind.FIRST_COVERED_GAME: {
      const covered = cutoff.coveredSlots.filter((slot) => slot.sportEventId === sportEvent.id);
      if (covered.length === 0) {
        return sportEvent;
      }
      // A test slot is never scheduled by the sync: it stands on its event's own timing until the
      // event is under way. After that, a later round or week (18.A0) opens at its own games' first
      // kickoff and starts when its slot does, moved by its games' results or by a root admin (#2013),
      // so the weeks after the first still take picks. A caller with no matches to hand keeps the event's
      // timing. Test and synced events never share a slot.
      if (covered.some((slot) => slot.isTestData)) {
        if (!testSlotsRunOnGames(covered, sportEvent) || matches.length === 0) return sportEvent;
        const coveredIds = new Set(covered.map((slot) => slot.seasonSlotId));
        const kickoffs = matches.filter((match) => coveredIds.has(match.slot.seasonSlotId))
          .flatMap((match) => match.games.flatMap((game) => gameKickoffOf(game, match)?.getTime() ?? []));
        return {
          // Started by its slot's status, which its games move as a synced slot's do (18.A).
          status: covered.some((slot) => isSeasonSlotStatusStarted(slot.status)) ? SportEventStatus.IN_PROGRESS : SportEventStatus.SCHEDULED,
          startDate: kickoffs.length === 0 ? null : new Date(Math.min(...kickoffs)),
        };
      }
      // Started by the one slot rule (`hasSeasonSlotStarted`, #3010): by the posted start alone,
      // passed through the window's start date, which every check reads with `hasSportEventStarted`.
      // The feed's status, and the event's own, never start it early.
      const starts = covered.flatMap((slot) => (
        slot.status === SeasonSlotStatus.CANCELLED || slot.startsAt === null ? [] : [slot.startsAt.getTime()]
      ));
      return {
        status: stillToStart(sportEvent.status),
        startDate: starts.length === 0 ? null : new Date(Math.min(...starts)),
      };
    }
    case ContestCutoffKind.GAME_START: {
      const match = matches.find((candidate) => candidate.games.some((game) => game.id === cutoff.sportEventRoundMatchGameId));
      const game = match?.games.find((candidate) => candidate.id === cutoff.sportEventRoundMatchGameId);
      if (!match || !game) {
        return sportEvent;
      }
      return gameWindow(game, match, sportEvent, now);
    }
  }
}

/**
 * One Game's window (#711, #2050), the timing a contest played on that Game alone (squares) closes,
 * draws and goes live by: at its posted kickoff (`gameKickoffOf`: Game 1's is its match's) or else
 * its event's start, by the one rule (`hasGameStarted`, #3058). The feed's status and period scores
 * never start it early. A cancelled Game never starts, so its window has no start and its contest
 * never goes live (settlement says so too, #2927).
 * A postponed Game whose kickoff is not ahead of `now` waits for its new date (#2701, Derek
 * 12-07): its window has no start, so claims stay open and the board is neither drawn nor taken
 * live at the old kickoff. Once the feed sends a new kickoff, the window runs to it. This is the
 * one-Game window only: a pick'em game's own lock (`hasMatchStarted`) still closes a postponed
 * game at its old kickoff.
 */
export function gameWindow(game: GameTiming, match: MatchKickoff, sportEvent: EventTiming, now: Date): EventTiming {
  const kickoff = gameKickoffOf(game, match) ?? sportEvent.startDate;
  const awaitingNewDate = game.status === MatchStatus.POSTPONED && (kickoff === null || kickoff.getTime() <= now.getTime());
  const noStart = game.status === MatchStatus.CANCELLED || awaitingNewDate;
  return { status: stillToStart(sportEvent.status), startDate: noStart ? null : kickoff };
}

/** Whether covered test slots on the event run on its games: once the event is under way (`cutoffTiming`). */
function testSlotsRunOnGames(coveredSlots: readonly Pick<CoveredSlotTiming, 'sportEventId' | 'isTestData'>[], sportEvent: EventTiming & { id: string }): boolean {
  return isSportEventStatusStarted(sportEvent.status) && coveredSlots.some((slot) => slot.sportEventId === sportEvent.id && slot.isTestData);
}

/**
 * Whether a contest's window on the event (`cutoffTiming`) runs on the event's games, so a caller
 * reads them only then: a squares contest's on its Game, and a test slot's once its event is under
 * way. A synced slot's window is the slot's own status and start.
 */
export function contestWindowReadsGames(
  contest: { contestType: ContestType; coveredSlots: readonly Pick<CoveredSlotTiming, 'sportEventId' | 'isTestData'>[] },
  sportEvent: EventTiming & { id: string },
): boolean {
  return contest.contestType === ContestType.SQUARES || testSlotsRunOnGames(contest.coveredSlots, sportEvent);
}

/**
 * A contest's window on one of its events (#2615): the timing every pick, entry and reveal check
 * of the contest reads for that event. It runs on the slots the contest covers there (a play-in
 * under way does not close a contest on the round after it), or for squares on its Game. `matches`
 * may hold other events' matches; only this event's are read.
 */
export function contestEventWindow(
  contest: Parameters<typeof contestCutoff>[1],
  rules: ContestRules | undefined,
  sportEvent: EventTiming & { id: string },
  matches: readonly (Parameters<typeof cutoffTiming>[2][number] & { sportEventId: string })[],
  now: Date,
): EventTiming {
  return cutoffTiming(contestCutoff(rules, contest), sportEvent, matches.filter((match) => match.sportEventId === sportEvent.id), now);
}

/** The status of a window still to start on an event: scheduled while the event is under way with its other games, else the event's own (postponed, say). */
function stillToStart(status: SportEventStatus): SportEventStatus {
  return status === SportEventStatus.IN_PROGRESS ? SportEventStatus.SCHEDULED : status;
}

/**
 * Whether a field contest starting at the slot waits for the games before it (#2015): the event
 * plays matches and the slot is not its first, so earlier slots' games feed its teams. A contest
 * starting at the event's first slot, or on an event played as one field, has no game to wait for,
 * so nothing is read for it.
 */
export function slotWaitsForFeedingGames(
  event: { playsMatches: boolean; slotDefinitionIds: readonly string[] },
  slotDefinitionId: string,
): boolean {
  return event.playsMatches && event.slotDefinitionIds.indexOf(slotDefinitionId) > 0;
}

/**
 * Whether every team of a Season slot is known (#2015): no side of the slot's games, cancelled ones
 * left out, still waits for the game feeding it. A contest picking from the field (tiered, budget,
 * sweepstakes) waits for it before it opens, since its field is the slot's teams; brackets and
 * pick'em pick sides, which can be "winner of". A slot with no game yet has nothing to decide.
 */
export function isSlotFieldDecided(
  matches: readonly (Pick<SportEventRoundMatch, 'status' | 'sides'> & { slot: Pick<SportEventRoundMatch['slot'], 'seasonSlotId'> })[],
  seasonSlotId: string,
): boolean {
  return matches.every((match) => match.slot.seasonSlotId !== seasonSlotId
    || match.status === MatchStatus.CANCELLED
    || match.sides.every((side) => side.sportEventParticipantId !== null));
}

/**
 * When an engine's picks close, and are revealed (#716): at its event's start (every roster pick,
 * and a bracket filled in before it starts), or at each game's own kickoff (weekly pick'em).
 */
export const PickWindow = {
  UNTIL_EVENT_START: 'UNTIL_EVENT_START',
  UNTIL_MATCH_START: 'UNTIL_MATCH_START',
} as const;
export type PickWindow = (typeof PickWindow)[keyof typeof PickWindow];

/** Contest statuses whose events take picks: OPEN, and ACTIVE while a later event is still to start. */
const PICKING_STATUSES = ACTIVE_LEAGUE_CONTEST_STATUSES;

/** Whether the contest's league is inactive, so it takes no entries or pick changes (#2692, `isLeagueReadOnly`). */
function isContestLeagueReadOnly(contest: Pick<Contest, 'leagueIsActive'>): boolean {
  return isLeagueReadOnly({ isActive: contest.leagueIsActive });
}

/** Whether entries can be created, renamed or left: the contest is OPEN, undrawn, and none of its events has started. */
export function areContestEntriesOpen(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueIsActive'>,
  sportEvents: readonly EventTiming[],
  now: Date,
): boolean {
  if (contest.status !== ContestStatus.OPEN || contest.drawnAt !== undefined || isContestLeagueReadOnly(contest)) {
    return false;
  }
  return !sportEvents.some((sportEvent) => hasSportEventStarted(sportEvent, now));
}

/** Whether one event's picks can change, and its lineup be submitted: the contest takes picks, is undrawn, and the event has not started. */
export function areEventPicksOpen(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueIsActive'>,
  sportEvent: EventTiming,
  now: Date,
): boolean {
  if (!PICKING_STATUSES.includes(contest.status) || contest.drawnAt !== undefined || isContestLeagueReadOnly(contest)) {
    return false;
  }
  return !hasSportEventStarted(sportEvent, now);
}

/**
 * Whether one event's picks are visible to everyone in the league, not only their owners.
 *
 * pool-master-dxd.13: picks are hidden from non-owners while the contest takes entries (DRAFT or
 * OPEN). Once it is live, each event's picks are revealed when that event starts (#713), so week
 * 7's picks stay hidden while week 6 is played. A random draw is public from the moment it is
 * dealt (#601): nobody chose those picks, so there is nothing to hide.
 */
export function areEventPicksRevealed(
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  sportEvent: EventTiming,
  now: Date,
): boolean {
  if (contest.drawnAt !== undefined) {
    return true;
  }
  if (contest.status === ContestStatus.DRAFT || contest.status === ContestStatus.OPEN) {
    return false;
  }
  return contest.status === ContestStatus.COMPLETED || hasSportEventStarted(sportEvent, now);
}

/**
 * Whether a game has kicked off, by the one rule (`hasGameStarted`, #3058): not cancelled, and its
 * posted kickoff (else its event's start) has passed. The feed's status never decides it.
 */
function hasMatchStarted(match: MatchTiming, sportEvent: EventTiming, now: Date): boolean {
  return hasGameStarted({ status: match.status, kickoff: match.scheduledDate ?? sportEvent.startDate }, now);
}

/**
 * Whether a game picked game by game has kicked off. As `hasMatchStarted`, except that an untimed
 * game of a round after the event's opening round has no kickoff yet (#785): its time comes once
 * the round before is played, so until it is set the game has not started (#3058).
 */
export function hasRoundMatchStarted(match: RoundMatchTiming, sportEvent: EventTiming, openingRoundNumber: number, now: Date): boolean {
  if (match.scheduledDate === null && match.roundNumber > openingRoundNumber) return false;
  return hasMatchStarted(match, sportEvent, now);
}

/** The event's opening round: the lowest round any of its games is played in, 1 for an event with none. */
export function openingRoundNumber(games: readonly Pick<RoundMatchTiming, 'roundNumber'>[]): number {
  return games.length > 0 ? Math.min(...games.map((game) => game.roundNumber)) : 1;
}

/**
 * Whether a pick on one game can change (#716), under the engine's pick window: until the event
 * starts, or until that game kicks off while the contest takes picks and the event is not over
 * (`hasRoundMatchStarted`: a later round's game waits on its time).
 */
export function areMatchPicksOpen(
  pickWindow: PickWindow,
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueIsActive'>,
  sportEvent: EventTiming,
  match: RoundMatchTiming,
  openingRound: number,
  now: Date,
): boolean {
  switch (pickWindow) {
    case PickWindow.UNTIL_EVENT_START:
      return areEventPicksOpen(contest, sportEvent, now);
    case PickWindow.UNTIL_MATCH_START:
      if (!PICKING_STATUSES.includes(contest.status) || contest.drawnAt !== undefined || isContestLeagueReadOnly(contest)) {
        return false;
      }
      // A cancelled game never starts, and takes no pick either.
      return !isSportEventStatusFinished(sportEvent.status) && match.status !== MatchStatus.CANCELLED && !hasRoundMatchStarted(match, sportEvent, openingRound, now);
  }
}

/**
 * Whether a pick on one game is visible to everyone in the league (#716). Under a game-by-game
 * window each pick is revealed at its own game's kickoff, so a Thursday pick shows while the
 * Sunday picks stay hidden; otherwise the event's picks are revealed together.
 */
export function areMatchPicksRevealed(
  pickWindow: PickWindow,
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  sportEvent: EventTiming,
  match: RoundMatchTiming,
  openingRound: number,
  now: Date,
): boolean {
  switch (pickWindow) {
    case PickWindow.UNTIL_EVENT_START:
      return areEventPicksRevealed(contest, sportEvent, now);
    case PickWindow.UNTIL_MATCH_START:
      if (contest.status === ContestStatus.DRAFT || contest.status === ContestStatus.OPEN) {
        return false;
      }
      return contest.status === ContestStatus.COMPLETED
        || isSportEventStatusFinished(sportEvent.status)
        || hasRoundMatchStarted(match, sportEvent, openingRound, now);
  }
}

/**
 * One covered slot's pick window (#2016): when its picks close, and whether they are open now and
 * revealed. A slot's picks open once its matchups are known (every side of its games decided; a
 * slot played as a field at once) and close at its first Game, the contest's cutoff on that slot alone; they
 * are revealed from then. `hasClosed` is whether that cutoff has passed. A slot no event plays yet
 * has no window so far. There is no opening time: matchups becoming known is a state, not a time.
 */
export type SlotPickWindow = { closesAt: Date | null; isOpen: boolean; isRevealed: boolean; hasClosed: boolean };

type SlotWindowMatch = Pick<SportEventRoundMatch, 'status' | 'sides' | 'scheduledDate'> & { slot: Pick<SportEventRoundMatch['slot'], 'seasonSlotId'>; games: readonly GameTiming[] };

/**
 * Whose window a slot's picks follow (#2016): `SLOT`, its own, for a contest picked slot by slot
 * (pick'em and survivor weeks); `CONTEST`, the contest's one window, closing at its first covered
 * Game, for a contest picked once (a bracket over four rounds, a field contest).
 */
export const PickWindowScope = { SLOT: 'SLOT', CONTEST: 'CONTEST' } as const;
export type PickWindowScope = (typeof PickWindowScope)[keyof typeof PickWindowScope];

/**
 * The pick window of one covered slot of a contest, at `now`: the contest's cutoff (`cutoffTiming`),
 * taken on that slot alone for `SLOT` scope, opened by `areEventPicksOpen` once the slot's matchups
 * are known and revealed by `areEventPicksRevealed`. `matches` are the slot's event's games. For
 * `CONTEST` scope the caller passes the contest's first covered slot, whose window every slot shares.
 */
export function slotPickWindow(
  contest: Pick<Contest, 'status' | 'drawnAt' | 'leagueIsActive'>,
  cutoff: ContestCutoff,
  slot: CoveredSlotTiming & { seasonSlotId: string; slotDefinitionId: string },
  sportEvent: (EventTiming & { id: string; slotDefinitions: readonly Pick<SportEventSlotDefinition, 'id' | 'matchFormat'>[] }) | undefined,
  matches: readonly SlotWindowMatch[],
  now: Date,
  scope: PickWindowScope,
): SlotPickWindow {
  if (sportEvent === undefined) return { closesAt: null, isOpen: false, isRevealed: false, hasClosed: false };
  const ofSlot = cutoff.kind === ContestCutoffKind.FIRST_COVERED_GAME && scope === PickWindowScope.SLOT ? { ...cutoff, coveredSlots: [slot] } : cutoff;
  const timing = cutoffTiming(ofSlot, sportEvent, matches, now);
  // A slot played as a field (a golf round, a race) has no matchups to wait for.
  const playsMatches = sportEvent.slotDefinitions.some((definition) => definition.id === slot.slotDefinitionId && definition.matchFormat === MatchFormat.HEAD_TO_HEAD);
  const matchupsKnown = !playsMatches
    || (matches.some((match) => match.slot.seasonSlotId === slot.seasonSlotId && match.status !== MatchStatus.CANCELLED)
      && isSlotFieldDecided(matches, slot.seasonSlotId));
  return {
    closesAt: timing.startDate,
    isOpen: matchupsKnown && areEventPicksOpen(contest, timing, now),
    isRevealed: areEventPicksRevealed(contest, timing, now),
    hasClosed: hasSportEventStarted(timing, now),
  };
}

/**
 * Whether a contest's picking is over (#2016): it takes no more picks on any covered slot, since it
 * is final, its draw dealt them, or every covered slot's window has closed. A contest in Set up has
 * not begun picking; a slot no event plays yet has not closed, so is still to be picked.
 */
export function isContestPickingOver(
  contest: Pick<Contest, 'status' | 'drawnAt'>,
  windows: readonly Pick<SlotPickWindow, 'hasClosed'>[],
): boolean {
  if (contest.status === ContestStatus.DRAFT) return false;
  if (!PICKING_STATUSES.includes(contest.status) || contest.drawnAt !== undefined) return true;
  return windows.every((window) => window.hasClosed);
}
