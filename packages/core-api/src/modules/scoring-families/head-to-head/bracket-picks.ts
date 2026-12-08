/**
 * Bracket picks (#721, plans/knockout-and-pickem-design.md §5.2 Q5.3): an entry fills in the winner
 * of every game of a knockout before it starts, all the way to the final. The pure rules, all here:
 *
 * - **Which teams a game offers** is the entry's own earlier picks: a side a link fills holds the
 *   entry's pick of the game feeding it. In a reseeded round (the NFL after Wild Card weekend) the
 *   entry's picked winners are paired by seed, the same rule the admin's proposal follows
 *   (`proposeRoundMatchups`), so each entry sees its own predicted next games. A team placed straight
 *   into a later round (a bye) holds its side; a bye seated on a later round's slot but on no match
 *   yet (the NFL's 1 seeds, #2749, `reseedByesOf`) enters that round's reseeding with the entry's
 *   picked winners. The first round's sides are the real teams.
 * - **A pick stands** only while it names a team the entry's picks put in its game. Changing an
 *   earlier pick strands the later picks that depended on it, and `resolveBracketPicks` drops them,
 *   round by round, so a stranded pick also strands the picks that followed from it.
 * - **The bracket is the contest's covered rounds** (#2014, `contestCoveredGames`): an event's
 *   play-in, which a bracket template leaves out, takes no pick.
 * - **Scoring** reuses the knockout round points (`KnockoutRoundPointsSettings`): a pick in round N
 *   is correct when its team won its round-N game, wherever the reseeding placed that game, and earns
 *   the points of round N's place among the bracket's rounds (`coveredRoundPoints`: its first round
 *   scores `pointsPerWin`, whatever its number in the event) plus the upset bonus of the game it won. A pick whose team is out is
 *   busted. Max possible points (design Q3.10) adds the round points of every pick still pending; it
 *   is an upper bound, since two teams still in can meet before the round the entry picked them to win.
 * - **A team withdrawn after the draw** (#704) and replaced in its first-round place is no longer
 *   in its game, but a pick of it made before stands, and loses in the first round: busted from
 *   its first game on, as is every later pick of it. A new pick can't name it.
 * - **The tiebreaker** is the total points scored in the final, both teams together (design §5.2);
 *   the entry closest to it ranks first among entries with the same points.
 */
import {
  MatchSideOutcome,
  opposingSideOf,
  sideParticipantId,
  winningSide,
  MatchStatus,
  PickOutcome,
  SlotKind,
  PlayInLinkTargetKind,
  PlayInOutcome,
  playInSeatsFeeding,
  finalRoundsOfMatches,
  coveredRoundPoints,
  coversMatchRound,
  playsKnockoutRounds,
  type ContestRoundCoverage,
  type KnockoutRoundPointsSettings,
  type SportEventRoundMatch,
  compareTieOrders,
  rankSortedStandings,
  tiebreakerDistance,
} from '@poolmaster/shared/domain';
import type { EventBracketSeats } from '@poolmaster/shared/db';
import { proposeRoundMatchups, reseededRounds, type ReseedBye } from '../../events/bracket-reseed';
import { gameTotalPoints, slotTiebreakerGame } from './game-picks';
import { byeEntries, upsetBonusFor } from './score-team';

/** What a pick names (10h.2f.2): a team, or a main-round seat a play-in feeds, picked as the seat. */
export const PickHolderKind = {
  TEAM: 'TEAM',
  FED_SEAT: 'FED_SEAT',
} as const;
export type PickHolderKind = (typeof PickHolderKind)[keyof typeof PickHolderKind];

/**
 * What one pick, or one side of an entry's predicted game, holds: a team (its field row), or a
 * play-in-fed seat (its Season seat), whichever team comes through it. Compared by `sameHolder`.
 */
export type PickHolder =
  | { kind: typeof PickHolderKind.TEAM; participantId: string }
  | { kind: typeof PickHolderKind.FED_SEAT; seasonSeatId: string };

/** Whether two holders name the same team or the same seat. */
function sameHolder(left: PickHolder | null, right: PickHolder | null): boolean {
  if (left === null || right === null) return false;
  if (left.kind === PickHolderKind.TEAM) return right.kind === PickHolderKind.TEAM && right.participantId === left.participantId;
  return right.kind === PickHolderKind.FED_SEAT && right.seasonSeatId === left.seasonSeatId;
}

/** A team as a holder. */
function teamHolder(participantId: string): PickHolder {
  return { kind: PickHolderKind.TEAM, participantId };
}

/** One bracket pick: a team, or a play-in-fed seat (10h.2f.2), an entry says wins one game. Exactly one is set. */
export interface BracketPick {
  sportEventRoundMatchId: string;
  sportEventParticipantId: string | null;
  fedSeasonSeatId: string | null;
}

/** What a pick names. The database holds exactly one of its team and its fed seat. */
export function holderOf(pick: Pick<BracketPick, 'sportEventParticipantId' | 'fedSeasonSeatId'>): PickHolder {
  if (pick.fedSeasonSeatId !== null) return { kind: PickHolderKind.FED_SEAT, seasonSeatId: pick.fedSeasonSeatId };
  if (pick.sportEventParticipantId === null) throw new Error('A pick names neither a team nor a fed seat.');
  return teamHolder(pick.sportEventParticipantId);
}

/**
 * A main-round side a play-in feeds (10h.2f.2), on the event's stored match: the Season seat it is,
 * and that seat's seed. Built from the play-in links by `fedSeatsOf`.
 */
export interface FedSeat {
  seasonSeatId: string;
  sportEventRoundMatchId: string;
  sideNumber: number;
  seed: number | null;
  seedGroupId: string | null;
  /** The participants seated in the play-in games behind the seat: who a pick of it may turn out to be. */
  candidateParticipantIds: string[];
}

/**
 * The event's first-round sides a play-in feeds (10h.2f.2), on its stored matches: each WINNER
 * link's seat, on the stored match of its slot and number, with its seed, its seed group, and the
 * teams seated behind it (`playInSeatsFeeding`), the participants a member's seat pick may turn
 * out to be. A seat whose match is not stored yet feeds nothing.
 */
export function fedSeatsOf(eventSeats: Pick<EventBracketSeats, 'seats' | 'playInLinks'> | null, matches: readonly Pick<SportEventRoundMatch, 'id' | 'matchNumber' | 'slot'>[]): FedSeat[] {
  if (eventSeats === null) return [];
  return eventSeats.playInLinks.flatMap((link) => {
    if (link.outcome !== PlayInOutcome.WINNER || link.target.kind !== PlayInLinkTargetKind.SEAT) return [];
    const { seatId } = link.target;
    const seat = eventSeats.seats.find((each) => each.seatId === seatId);
    const match = seat === undefined ? undefined : matches.find((each) => each.slot.seasonSlotId === seat.slotId && each.matchNumber === seat.matchNumber);
    if (seat === undefined || match === undefined || seat.startingSideNumber === null) return [];
    const behind = playInSeatsFeeding(seatId, eventSeats.seats, eventSeats.playInLinks)?.seats ?? [];
    return [{
      seasonSeatId: seatId,
      sportEventRoundMatchId: match.id,
      sideNumber: seat.startingSideNumber,
      seed: seat.seed,
      seedGroupId: seat.seedGroupId,
      candidateParticipantIds: behind.flatMap((each) => (each.participantId === null ? [] : [each.participantId])),
    }];
  });
}

/**
 * The team a holder means now (10h.2f.2): a team holder's team; a fed seat's the team that came
 * through it, on its side once its play-in is final, else null (pending). The one way any reader
 * turns a pick into a team.
 */
export function pickedTeamOf(holder: PickHolder, bracket: readonly Pick<SportEventRoundMatch, 'id' | 'sides'>[], fedSeats: readonly FedSeat[]): string | null {
  if (holder.kind === PickHolderKind.TEAM) return holder.participantId;
  const seat = fedSeats.find((each) => each.seasonSeatId === holder.seasonSeatId);
  const match = seat === undefined ? undefined : bracket.find((each) => each.id === seat.sportEventRoundMatchId);
  return match?.sides.find((side) => side.sideNumber === seat?.sideNumber)?.sportEventParticipantId ?? null;
}

/**
 * What an entry's picks put in one game, by side number (#2016): each of the game's sides, with
 * null until the picks that decide it are made.
 */
export type PredictedSides = ReadonlyMap<number, PickHolder | null>;

/** What an entry's picks put on one side of a game, or null while nothing is. */
export function predictedOn(sides: PredictedSides | undefined, sideNumber: number): PickHolder | null {
  return sides?.get(sideNumber) ?? null;
}

/** The side number of a game an entry's picks put a holder on, or null when they put it on neither. */
export function predictedSideOf(sides: PredictedSides | undefined, holder: PickHolder): number | null {
  for (const [sideNumber, placed] of sides ?? []) {
    if (sameHolder(placed, holder)) return sideNumber;
  }
  return null;
}

/** A game's real teams as predicted sides: what a pick'em or survivor pick chooses between. */
export function realSides(match: Pick<SportEventRoundMatch, 'sides'>): PredictedSides {
  return new Map(match.sides.map((side) => [side.sideNumber, side.sportEventParticipantId === null ? null : teamHolder(side.sportEventParticipantId)]));
}

/** A game's lowest side number: side 1. */
function firstSideNumber(match: Pick<SportEventRoundMatch, 'sides'>): number {
  return Math.min(...match.sides.map((side) => side.sideNumber));
}

export interface ResolvedBracket<Pick extends BracketPick> {
  /** Each game's predicted sides, by match id. */
  sides: Map<string, PredictedSides>;
  /** The picks that stand. */
  kept: Pick[];
  /** The picks whose team the entry's earlier picks no longer put in the game. */
  stranded: Pick[];
}

/**
 * The games a contest picks, whatever its type (#2014, #2016): every game of the slots it covers,
 * with cancelled games left out. A play-in its template leaves out is no part of it: in a bracket
 * its winner fills a first covered round side, as a real team.
 */
export function contestCoveredGames<Match extends Pick<SportEventRoundMatch, 'status' | 'slot'>>(
  matches: readonly Match[],
  coverage: ContestRoundCoverage,
): Match[] {
  return matches.filter((match) => match.status !== MatchStatus.CANCELLED && coversMatchRound(coverage, match));
}

/** A contest bracket's rounds by number, lowest first: the covered rounds `contestCoveredGames` keeps. */
function bracketRoundNumbers(bracket: readonly Pick<SportEventRoundMatch, 'roundNumber'>[]): number[] {
  return [...new Set(bracket.map((match) => match.roundNumber))].sort((left, right) => left - right);
}

/**
 * The id reseeding knows a holder by: a team's field row, or a fed seat's Season seat, whose seed
 * `seedOf` is given alongside the teams' (two tables' ids, never a built key).
 */
function reseedIdOf(holder: PickHolder | null): string | null {
  if (holder === null) return null;
  return holder.kind === PickHolderKind.TEAM ? holder.participantId : holder.seasonSeatId;
}

/** The game as the entry's picks play it: its predicted holders, and the side number the entry picked to win, if any. */
function withSides(match: SportEventRoundMatch, sides: PredictedSides, winnerNumber: number | null = null): SportEventRoundMatch {
  return {
    ...match,
    sides: match.sides.map((side) => ({
      ...side,
      sportEventParticipantId: reseedIdOf(predictedOn(sides, side.sideNumber)),
      outcome: winnerNumber === null ? MatchSideOutcome.PENDING : side.sideNumber === winnerNumber ? MatchSideOutcome.WON : MatchSideOutcome.LOST,
    })),
  };
}

/**
 * Each game's predicted sides under the entry's picks, and which picks stand. `bracket` is the
 * event's games (cancelled ones left out); `seedOf` is the field's seeds (`knockoutSeeds`);
 * `withdrawn` the rows withdrawn after the draw (`withdrawnRowIds` in score-team), whose first-round
 * picks stand; `fedSeats` the first-round sides a play-in feeds, each held by its seat, before and
 * after the play-in is played (10h.2f.2), so a pick of one never changes meaning; `reseedByes` the
 * teams seated to enter a reseeded round on no match of it (#2749, `reseedByesOf`), each joining
 * that round's reseeding until a side of it names the team.
 */
export function resolveBracketPicks<Pick extends BracketPick>(
  bracket: readonly SportEventRoundMatch[],
  picks: readonly Pick[],
  seedOf: ReadonlyMap<string, number | null>,
  withdrawn: ReadonlySet<string> = new Set(),
  fedSeats: readonly FedSeat[] = [],
  reseedByes: readonly ReseedBye[] = [],
): ResolvedBracket<Pick> {
  const rounds = [...new Set(bracket.map((match) => match.roundNumber))].sort((left, right) => left - right);
  // poolmaster-allow-position: round numbers sorted ascending: the lowest is the first round
  const firstRound = rounds.at(0);
  const reseeded = reseededRounds(bracket);
  const pickByMatchId = new Map(picks.map((pick) => [pick.sportEventRoundMatchId, pick]));
  const feederOf = (matchId: string, sideNumber: number) => bracket.find((match) => match.advancesToMatchId === matchId && match.advancesToSideNumber === sideNumber);

  const sides = new Map<string, PredictedSides>();
  const kept: Pick[] = [];
  const stranded: Pick[] = [];
  // The bracket as the entry's picks play it: each game it picked is decided for its team.
  const predicted: SportEventRoundMatch[] = [];
  const keptHolderByMatchId = new Map<string, PickHolder>();
  const byes = byeEntries(bracket);
  // Reseeding reads a fed seat by its seat's id and seed, and gives back ids: each holder in play, by that id.
  const reseedSeeds = new Map([...seedOf, ...fedSeats.map((seat) => [seat.seasonSeatId, seat.seed] as const)]);
  const holderByReseedId = new Map<string, PickHolder>(reseedByes.map((bye) => [bye.sportEventParticipantId, teamHolder(bye.sportEventParticipantId)]));
  const fedSeatOn = (matchId: string, sideNumber: number) => fedSeats.find((seat) => seat.sportEventRoundMatchId === matchId && seat.sideNumber === sideNumber);

  for (const roundNumber of rounds) {
    const round = bracket
      .filter((match) => match.roundNumber === roundNumber)
      .sort((left, right) => left.matchNumber - right.matchNumber);
    const placeSides = (match: SportEventRoundMatch): PredictedSides => {
      const placed = new Map<number, PickHolder | null>();
      for (const { sideNumber } of match.sides) {
        const team = sideParticipantId(match, sideNumber);
        const feeder = feederOf(match.id, sideNumber);
        const fed = roundNumber === firstRound ? fedSeatOn(match.id, sideNumber) : undefined;
        const value: PickHolder | null = fed !== undefined
          ? { kind: PickHolderKind.FED_SEAT, seasonSeatId: fed.seasonSeatId }
          : roundNumber === firstRound
            ? team === null ? null : teamHolder(team)
            : feeder !== undefined
              ? keptHolderByMatchId.get(feeder.id) ?? null
              // A team the event placed here without playing an earlier round is a bye; any other
              // team on an unlinked side got there by results, which the entry predicts for itself.
              : team !== null && byes.get(team)?.entersAtRound === roundNumber ? teamHolder(team) : null;
        const id = reseedIdOf(value);
        if (value !== null && id !== null) holderByReseedId.set(id, value);
        placed.set(sideNumber, value);
      }
      return placed;
    };
    let placements = round.map((match) => ({ match, placed: placeSides(match) }));
    if (roundNumber !== firstRound && reseeded.has(roundNumber)) {
      const { matchups } = proposeRoundMatchups(
        [...predicted, ...placements.map(({ match, placed }) => withSides(match, placed))],
        roundNumber,
        reseedSeeds,
        reseedByes,
      );
      placements = placements.map(({ match, placed }) => {
        const matchup = matchups.find((candidate) => candidate.matchNumber === match.matchNumber);
        return {
          match,
          placed: matchup === undefined
            ? placed
            : new Map(matchup.sides.map((each) => [each.sideNumber, holderByReseedId.get(each.sportEventParticipantId) ?? null])),
        };
      });
    }
    for (const { match, placed } of placements) {
      sides.set(match.id, placed);
      const pick = pickByMatchId.get(match.id);
      const holder = pick === undefined ? null : holderOf(pick);
      const winnerSide = holder === null ? null : predictedSideOf(placed, holder);
      // A first-round pick of a team withdrawn from this game stands, and carries the team on.
      const pickedWithdrawn = holder !== null && holder.kind === PickHolderKind.TEAM && roundNumber === firstRound && withdrawn.has(holder.participantId);
      if (pickedWithdrawn) {
        // The withdrawn team is on no side of the stored game any more, so reseeding learns it here.
        holderByReseedId.set(holder.participantId, holder);
      }
      if (pick !== undefined && holder !== null && (winnerSide !== null || pickedWithdrawn)) {
        kept.push(pick);
        keptHolderByMatchId.set(match.id, holder);
      } else if (pick !== undefined) {
        stranded.push(pick);
      }
      // A withdrawn team the entry picked wins its game in the entry's bracket, so reseeding moves it on.
      predicted.push(pickedWithdrawn
        ? { ...withSides(match, new Map([[firstSideNumber(match), holder]]), firstSideNumber(match)), status: MatchStatus.COMPLETED }
        : { ...withSides(match, placed, winnerSide), status: winnerSide === null ? MatchStatus.SCHEDULED : MatchStatus.COMPLETED });
    }
  }
  return { sides, kept, stranded };
}

/**
 * Why an event's games cannot be filled in as a bracket, or null when they can: every game must
 * offer two teams once the games before it are picked, so a first-round team still to be decided,
 * a later game no earlier game leads to, or a bracket without a single final is refused. Checked
 * by filling the bracket in with each game's side-1 team, with the byes seated to enter a reseeded
 * round on no match of it (`reseedByes`, #2749). A play-in game that fills a seat rather than a
 * later game (`fillsSeatOnly`) is no game of the bracket: a member picks the seat it feeds as that
 * seat (`fedSeats`, 10h.2f.2), so a bracket whose play-in sends a loser on to another play-in game
 * is one (#2778). A play-in game whose winner goes on to a later game is picked like any other.
 */
export function findBracketProblem(
  games: readonly SportEventRoundMatch[],
  seedOf: ReadonlyMap<string, number | null>,
  reseedByes: readonly ReseedBye[] = [],
  fedSeats: readonly FedSeat[] = [],
): string | null {
  const bracket = games.filter((match) => !fillsSeatOnly(match));
  if (bracket.length === 0) {
    return 'it has no games';
  }
  const rounds = [...new Set(bracket.map((match) => match.roundNumber))].sort((left, right) => left - right);
  // The final is the game of the final's round (#2006), never the last round's.
  const finalRounds = finalRoundsOfMatches(bracket);
  const finals = bracket.filter((match) => finalRounds.has(match.roundNumber));
  if (finals.length !== 1) {
    return `its final has ${finals.length} games, not one`;
  }
  const picks: BracketPick[] = [];
  for (const roundNumber of rounds) {
    const { sides } = resolveBracketPicks(bracket, picks, seedOf, new Set(), fedSeats, reseedByes);
    for (const match of bracket.filter((candidate) => candidate.roundNumber === roundNumber)) {
      const placed = sides.get(match.id);
      const teams = match.sides.map((side) => predictedOn(placed, side.sideNumber));
      const first = predictedOn(placed, firstSideNumber(match));
      if (first === null || teams.some((team) => team === null)) {
        return `game ${match.matchNumber} of round ${roundNumber} has a team that no pick can decide`;
      }
      picks.push(first.kind === PickHolderKind.TEAM
        ? { sportEventRoundMatchId: match.id, sportEventParticipantId: first.participantId, fedSeasonSeatId: null }
        : { sportEventRoundMatchId: match.id, sportEventParticipantId: null, fedSeasonSeatId: first.seasonSeatId });
    }
  }
  return null;
}

/**
 * Whether an event's games are a slate of one-off games (#2225): every game in one round of a
 * TOURNAMENT slot, none whose winner moves on, such as a season's bowl games. Each is its own
 * final, so knockout round points score a win at the round's one value. A regular-season week's
 * games are not one (#715), nor a knockout's first round placed before its later rounds are
 * linked: their slots are WEEK and knockout-round kinds.
 */
function isOneRoundSlate(games: ReadonlyArray<Pick<SportEventRoundMatch, 'roundNumber' | 'advancesToMatchId' | 'slot'>>): boolean {
  return games.length > 0
    && new Set(games.map((game) => game.roundNumber)).size === 1
    && games.every((game) => game.advancesToMatchId === null && game.slot.slotKind === SlotKind.TOURNAMENT);
}

/**
 * Why knockout round points cannot score an event's games, or null when they can (#2225): a
 * win scores its round's value, so the event must play a knockout round, and its knockout
 * rounds' games must be a bracket (`findBracketProblem`) or a slate of one-off games
 * (`isOneRoundSlate`). Only knockout-round games are judged (`playsKnockoutRounds`, #2241): a
 * soccer tournament's group matchdays and its third-place play-off score nothing. An event whose
 * knockout rounds have no games yet, such as a tournament before its group stage ends, passes:
 * its rounds are its slots', and its bracket is checked as the sync places it. A bracket pick'em
 * still needs a bracket: its entry picks every game to the one final.
 */
export function findKnockoutProblem(
  games: readonly SportEventRoundMatch[],
  seedOf: ReadonlyMap<string, number | null>,
  rounds: ReadonlyArray<{ slot: { slotKind: SlotKind } }>,
  reseedByes: readonly ReseedBye[] = [],
  fedSeats: readonly FedSeat[] = [],
): string | null {
  if (!rounds.some((round) => playsKnockoutRounds(round.slot.slotKind))) {
    return 'it plays no knockout round';
  }
  const knockout = knockoutGames(games);
  if (knockout.length === 0) {
    return null;
  }
  return isOneRoundSlate(knockout) ? null : findBracketProblem(knockout, seedOf, reseedByes, fedSeats);
}

/** Whether a game is a play-in's, played in a PLAY_IN slot to fill the bracket's seats (#2369). */
export function isPlayInGame(game: Pick<SportEventRoundMatch, 'slot'>): boolean {
  return game.slot.slotKind === SlotKind.PLAY_IN;
}

/**
 * A play-in game whose winner goes to a seat (a play-in link), not on to a later game of the event:
 * the NBA's play-in, whose winners take the 7 and 8 seats, is left out of the bracket check. A
 * First Four game, whose winner goes on to its first-round game (`advancesToMatchId`), is not: it
 * stays a game the bracket picks.
 */
function fillsSeatOnly(game: Pick<SportEventRoundMatch, 'slot' | 'advancesToMatchId'>): boolean {
  return isPlayInGame(game) && game.advancesToMatchId === null;
}

/** An event's games played in knockout rounds (`playsKnockoutRounds`, #2241): its group matchdays' and third-place play-off's left out. */
export function knockoutGames<Game extends Pick<SportEventRoundMatch, 'slot'>>(games: readonly Game[]): Game[] {
  return games.filter((game) => playsKnockoutRounds(game.slot.slotKind));
}

/** One pick as the results score it. */
export interface ScoredBracketPick {
  outcome: PickOutcome;
  /** What it earned: null while pending, 0 when busted. */
  points: number | null;
}

export interface BracketScore {
  points: number;
  maxPossiblePoints: number;
  correctPickCount: number;
  /** Picks whose game or team is decided: correct or busted. */
  decidedPickCount: number;
  /** Each pick's outcome, by match id. */
  picks: Map<string, ScoredBracketPick>;
}

/**
 * Scores an entry's standing picks against the bracket's results. `bracket` holds the contest's
 * games (`contestCoveredGames`), with each completed game's winner; a team in `withdrawn` lost in
 * its first round. A fed seat's pick (10h.2f.2) scores as the team that came through the seat
 * (`pickedTeamOf`), whose seed is the seat's; while its play-in is unplayed it is pending.
 */
export function scoreBracketPicks(
  bracket: readonly SportEventRoundMatch[],
  picks: readonly BracketPick[],
  seedOf: ReadonlyMap<string, number | null>,
  settings: KnockoutRoundPointsSettings,
  withdrawn: ReadonlySet<string> = new Set(),
  fedSeats: readonly FedSeat[] = [],
): BracketScore {
  const roundByMatchId = new Map(bracket.map((match) => [match.id, match.roundNumber]));
  const rounds = bracketRoundNumbers(bracket);
  /** For each team, the games it won by round (with the team it beat), and the round it lost in. */
  const wins = new Map<string, Map<number, string | null>>();
  const firstRound = Math.min(...bracket.map((match) => match.roundNumber));
  const lostIn = new Map<string, number>([...withdrawn].map((sportEventParticipantId) => [sportEventParticipantId, firstRound]));
  for (const match of bracket) {
    const winnerSide = winningSide(match);
    if (match.status !== MatchStatus.COMPLETED || winnerSide === null) continue;
    const winner = winnerSide.sportEventParticipantId;
    const loser = opposingSideOf(match, winnerSide.sideNumber).sportEventParticipantId;
    if (winner !== null) {
      const byRound = wins.get(winner) ?? new Map<number, string | null>();
      byRound.set(match.roundNumber, loser);
      wins.set(winner, byRound);
    }
    if (loser !== null) lostIn.set(loser, match.roundNumber);
  }

  const scored = new Map<string, ScoredBracketPick>();
  let points = 0;
  let pendingPoints = 0;
  let correctPickCount = 0;
  for (const pick of picks) {
    const roundNumber = roundByMatchId.get(pick.sportEventRoundMatchId);
    if (roundNumber === undefined) continue;
    const roundValue = coveredRoundPoints(settings, rounds, roundNumber);
    const team = pickedTeamOf(holderOf(pick), bracket, fedSeats);
    const beaten = team === null ? undefined : wins.get(team);
    const lostRound = team === null ? undefined : lostIn.get(team);
    if (team !== null && beaten?.has(roundNumber)) {
      const earned = roundValue + upsetBonusFor(
        settings.upsetBonusPerSeed,
        seedOf.get(team) ?? null,
        seedOf.get(beaten.get(roundNumber) ?? '') ?? null,
      );
      scored.set(pick.sportEventRoundMatchId, { outcome: PickOutcome.CORRECT, points: earned });
      points += earned;
      correctPickCount += 1;
    } else if (lostRound !== undefined && lostRound <= roundNumber) {
      scored.set(pick.sportEventRoundMatchId, { outcome: PickOutcome.BUSTED, points: 0 });
    } else {
      scored.set(pick.sportEventRoundMatchId, { outcome: PickOutcome.PENDING, points: null });
      pendingPoints += roundValue;
    }
  }
  return {
    points,
    maxPossiblePoints: points + pendingPoints,
    correctPickCount,
    decidedPickCount: [...scored.values()].filter((pick) => pick.outcome !== PickOutcome.PENDING).length,
    picks: scored,
  };
}

/** The bracket's final, its one game of the final's round (#2006); null while that round has not one game. */
export function bracketFinal(bracket: readonly SportEventRoundMatch[]): SportEventRoundMatch | null {
  const finalRounds = finalRoundsOfMatches(bracket);
  const finals = bracket.filter((match) => finalRounds.has(match.roundNumber));
  return finals.length === 1 ? finals[0] : null;
}

/**
 * The bracket's tiebreaker game (#2048): the game its final's slot names as its tiebreaker, which
 * the slot rule makes the championship once it is scheduled. Null while that slot names none of
 * the final's round.
 */
export function bracketTiebreakerGame(bracket: readonly SportEventRoundMatch[]): SportEventRoundMatch | null {
  const finalRounds = finalRoundsOfMatches(bracket);
  return slotTiebreakerGame(bracket.filter((match) => finalRounds.has(match.roundNumber)));
}

/** The tiebreaker game's combined score, both teams together, once it is played: what the tiebreaker guesses. */
export function finalTotalPoints(bracket: readonly SportEventRoundMatch[]): number | null {
  return gameTotalPoints(bracketTiebreakerGame(bracket));
}

export interface PredictionStandingInput {
  entryId: string;
  points: number;
  tiebreakerValue: number | null;
}

export interface RankedPredictionStanding {
  entryId: string;
  position: number;
  displayPosition: string;
}

/**
 * Ranks a prediction contest's entries for one event, a bracket or a pick'em week (#717), by
 * points, most first. Among equal points, once the tiebreaker's actual value is known the entry
 * whose guess is closest ranks first (`tiebreakerDistance`); an entry without one ranks after
 * those with one. Entries still level share a position ("T2"), as roster
 * standings do. Each standing comes back whole, with its place added, best first.
 */
export function rankPredictionStandings<Standing extends PredictionStandingInput>(
  standings: readonly Standing[],
  tiebreakerActual: number | null,
): Array<Standing & RankedPredictionStanding> {
  const sorted = standings
    .map((standing) => ({ standing, distance: tiebreakerDistance(standing.tiebreakerValue, tiebreakerActual) }))
    .sort((left, right) => right.standing.points - left.standing.points || compareTieOrders(left.distance, right.distance));
  const ranks = rankSortedStandings(sorted.map(({ standing, distance }) => ({ score: standing.points, tieOrder: distance })));
  return sorted.map(({ standing }, index) => ({ ...standing, ...ranks[index] }));
}
