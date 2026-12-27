/**
 * Bracket picks (#721, the #599 knockout plan §5.2 Q5.3): an entry fills in the winner
 * of every game of a knockout before it starts, all the way to the final. The pure rules, all here:
 *
 * - **Which teams a game offers** is the entry's own earlier picks: a side a link fills holds the
 *   entry's pick of the game feeding it. In a reseeded round (the NFL after Wild Card weekend) the
 *   entry's picked winners are paired by seed, the same rule the admin's proposal follows
 *   (`proposeRoundMatchups`), so each entry sees its own predicted next games. A team placed straight
 *   into a later round (a bye) holds its side; a bye seated on a later round's slot but on no match
 *   yet (the NFL's 1 seeds, #2749, `reseedByesOf`) enters that round's reseeding with the entry's
 *   picked winners. The first round's sides are the real teams.
 * - **A game its feeders' losers play** (a third-place game, `loserAdvancesToMatchId`, #3853) offers
 *   the team the entry picked to lose each feeding game: the holder across from its pick there. Its
 *   pick is pending while its team can still lose the feeding round and play it, and busted once
 *   the team went out earlier, won that round, or the game ended without its win.
 * - **A pick stands** only while it names a team the entry's picks put in its game. Changing an
 *   earlier pick strands the later picks that depended on it, and `resolveBracketPicks` drops them,
 *   round by round, so a stranded pick also strands the picks that followed from it.
 * - **The bracket is the contest's covered rounds** (#2014, `contestCoveredGames`): an event's
 *   play-in, which a bracket template leaves out, takes no pick.
 * - **Scoring** reuses the knockout round points (`KnockoutRoundPointsSettings`): a pick in round N
 *   is correct when its team won its round-N game, wherever the reseeding placed that game, and earns
 *   the points of round N's place among the bracket's rounds (`coveredRoundPoints`: its first round
 *   scores `pointsPerWin`, whatever its number in the event) plus the upset bonus of the game it won. A pick whose team is out is
 *   busted. A game losers play (a third-place game) is no round (#3862): it moves no round's value,
 *   and its pick scores what a pick of the round that sends its losers there scores
 *   (`losersGamePoints`). Max possible points (design Q3.10) adds the round points of every pick still pending; it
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
  type SportEventRoundMatchResults,
  type SportEventRoundMatchStructure,
  compareTieOrders,
  rankSortedStandings,
  tiebreakerDistance,
  openingRoundNumber,
  itemAt,
  soleItem,
} from '@poolmaster/shared/domain';
import type { EventBracketSeats } from '@poolmaster/shared/db';
import { proposeRoundMatchups, reseededRounds, type ReseedBye } from '../../events/bracket-reseed';
import { gameTotalPoints, slotTiebreakerGame } from './game-picks';
import { byeEntries, upsetBonusFor } from './score-team';
import { holderIdOf, holderOf, PickHolderKind, sameHolder, teamHolder, type PickHolder, type PickTeamColumns } from './pick-holder';

/** One bracket pick: a team, or a play-in-fed seat (10h.2f.2), an entry says wins one game. Exactly one is set. */
export interface BracketPick extends PickTeamColumns {
  sportEventRoundMatchId: string;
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
export function fedSeatsOf(eventSeats: Pick<EventBracketSeats, 'seats' | 'playInLinks'> | null, matches: readonly Pick<SportEventRoundMatchResults, 'id' | 'matchNumber' | 'slot'>[]): FedSeat[] {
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
export function pickedTeamOf(holder: PickHolder, bracket: readonly Pick<SportEventRoundMatchResults, 'id' | 'sides'>[], fedSeats: readonly FedSeat[]): string | null {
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
export function realSides(match: Pick<SportEventRoundMatchResults, 'sides'>): PredictedSides {
  return new Map(match.sides.map((side) => [side.sideNumber, side.sportEventParticipantId === null ? null : teamHolder(side.sportEventParticipantId)]));
}

/** A game's lowest side number: side 1. */
function firstSideNumber(match: Pick<SportEventRoundMatchResults, 'sides'>): number {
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
export function contestCoveredGames<Match extends Pick<SportEventRoundMatchResults, 'status' | 'slot'>>(
  matches: readonly Match[],
  coverage: ContestRoundCoverage,
): Match[] {
  return matches.filter((match) => match.status !== MatchStatus.CANCELLED && coversMatchRound(coverage, match));
}

/**
 * A contest bracket's knockout rounds by number, lowest first: the rounds of the games
 * `contestCoveredGames` keeps that knockout round points give a value each. A third-place game is
 * a match beside the bracket and no round of it (`playsKnockoutRounds`, #2177), so it moves no
 * round's value (#3862).
 */
function bracketRoundNumbers(bracket: readonly Pick<SportEventRoundMatchResults, 'roundNumber' | 'slot'>[]): number[] {
  return [...new Set(bracket.filter((match) => playsKnockoutRounds(match.slot.slotKind)).map((match) => match.roundNumber))]
    .sort((left, right) => left - right);
}

/**
 * What a correct pick of a game losers play (a third-place game) scores, before any upset bonus:
 * what a pick of the round that sends its losers there scores, so a third-place pick is worth a
 * semifinal pick. The one place this value is stated (#3862).
 */
function losersGamePoints(settings: KnockoutRoundPointsSettings, rounds: readonly number[], fedFromRound: number): number {
  return coveredRoundPoints(settings, rounds, fedFromRound);
}

/**
 * The id reseeding knows a holder by: a team's field row, or a fed seat's Season seat, whose seed
 * `seedOf` is given alongside the teams' (two tables' ids, never a built key).
 */
function reseedIdOf(holder: PickHolder | null): string | null {
  return holder === null ? null : holderIdOf(holder);
}

/** The game as the entry's picks play it: its predicted holders, and the side number the entry picked to win, if any. */
function withSides(match: SportEventRoundMatchStructure, sides: PredictedSides, winnerNumber: number | null = null): SportEventRoundMatchStructure {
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
  bracket: readonly SportEventRoundMatchStructure[],
  picks: readonly Pick[],
  seedOf: ReadonlyMap<string, number | null>,
  withdrawn: ReadonlySet<string> = new Set(),
  fedSeats: readonly FedSeat[] = [],
  reseedByes: readonly ReseedBye[] = [],
): ResolvedBracket<Pick> {
  const rounds = [...new Set(bracket.map((match) => match.roundNumber))].sort((left, right) => left - right);
  const firstRound = openingRoundNumber(bracket);
  const reseeded = reseededRounds(bracket);
  const pickByMatchId = new Map(picks.map((pick) => [pick.sportEventRoundMatchId, pick]));
  const feederOf = (matchId: string, sideNumber: number) => bracket.find((match) => match.advancesToMatchId === matchId && match.advancesToSideNumber === sideNumber);
  const loserFeederOf = (matchId: string, sideNumber: number) => bracket.find((match) => match.loserAdvancesToMatchId === matchId && match.loserAdvancesToSideNumber === sideNumber);

  const sides = new Map<string, PredictedSides>();
  const kept: Pick[] = [];
  const stranded: Pick[] = [];
  // The bracket as the entry's picks play it: each game it picked is decided for its team.
  const predicted: SportEventRoundMatchStructure[] = [];
  const keptHolderByMatchId = new Map<string, PickHolder>();
  /** Who the entry's picks say loses a game (#3853): the holder across from the one it picked, once both are known. */
  const predictedLoserOf = (matchId: string): PickHolder | null => {
    const winner = keptHolderByMatchId.get(matchId);
    const placed = sides.get(matchId);
    const winnerSide = winner === undefined ? null : predictedSideOf(placed, winner);
    if (placed === undefined || winnerSide === null) return null;
    return [...placed].find(([sideNumber]) => sideNumber !== winnerSide)?.[1] ?? null;
  };
  const byes = byeEntries(bracket);
  // Reseeding reads a fed seat by its seat's id and seed, and gives back ids: each holder in play, by that id.
  const reseedSeeds = new Map([...seedOf, ...fedSeats.map((seat) => [seat.seasonSeatId, seat.seed] as const)]);
  const holderByReseedId = new Map<string, PickHolder>(reseedByes.map((bye) => [bye.sportEventParticipantId, teamHolder(bye.sportEventParticipantId)]));
  const fedSeatOn = (matchId: string, sideNumber: number) => fedSeats.find((seat) => seat.sportEventRoundMatchId === matchId && seat.sideNumber === sideNumber);

  for (const roundNumber of rounds) {
    const round = bracket
      .filter((match) => match.roundNumber === roundNumber)
      .sort((left, right) => left.matchNumber - right.matchNumber);
    const placeSides = (match: SportEventRoundMatchStructure): PredictedSides => {
      const placed = new Map<number, PickHolder | null>();
      for (const { sideNumber } of match.sides) {
        const team = sideParticipantId(match, sideNumber);
        const feeder = feederOf(match.id, sideNumber);
        const loserFeeder = loserFeederOf(match.id, sideNumber);
        const fed = roundNumber === firstRound ? fedSeatOn(match.id, sideNumber) : undefined;
        const value: PickHolder | null = fed !== undefined
          ? { kind: PickHolderKind.FED_SEAT, seasonSeatId: fed.seasonSeatId }
          : roundNumber === firstRound
            ? team === null ? null : teamHolder(team)
            : feeder !== undefined
              ? keptHolderByMatchId.get(feeder.id) ?? null
              // A side a game's loser goes to (a third-place game's) holds the team the entry picked to lose it.
              : loserFeeder !== undefined
                ? predictedLoserOf(loserFeeder.id)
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
    // A reseeded round follows a round of the bracket, so the opening round is never one.
    if (reseeded.has(roundNumber)) {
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
 * round on no match of it (`reseedByes`, #2749). Once the event's seats say which first-round
 * sides a play-in feeds (`fedSeats`, 10h.2f.2), the play-in's games are no game of the bracket: a
 * member picks each such side as its seat, so a play-in that sends a loser on to another play-in
 * game (the NBA's) is a bracket (#2778). Without them, a play-in game is judged like any other,
 * its winner filling the side it advances to (a First Four on an event with no seats).
 */
export function findBracketProblem(
  games: readonly SportEventRoundMatchStructure[],
  seedOf: ReadonlyMap<string, number | null>,
  reseedByes: readonly ReseedBye[] = [],
  fedSeats: readonly FedSeat[] = [],
): string | null {
  const bracket = fedSeats.length === 0 ? games : games.filter((match) => !isPlayInGame(match));
  if (bracket.length === 0) {
    return 'it has no games';
  }
  const rounds = [...new Set(bracket.map((match) => match.roundNumber))].sort((left, right) => left - right);
  // The final is the game of the final's round (#2006), never the last round's.
  // A bracket contest's entry picks every game to the final, so its final is where the links end (#3722).
  const finalRounds = finalRoundsOfMatches(bracket, null);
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
 * Why knockout round points cannot score an event's games, or null when they can (#2225, #3722):
 * a win scores the value of the round its Game states (the event's own round the Game sits in, a
 * fed fact, held by the match's required round), so the event must play a knockout round, and
 * nothing more is asked. No link between its games is: a fed draw's links are never known ahead
 * (a Slam draw, a cup drawn each year), and its games are never ordered by date or number to guess
 * them. A bracket contest, whose entry picks every game ahead, asks for its bracket apart
 * (`findBracketProblem`). `rounds` are the event's rounds, or its games, which each carry their
 * round's slot: a soccer tournament's group matchdays play no knockout round (#2241).
 */
export function findKnockoutProblem(rounds: ReadonlyArray<{ slot: { slotKind: SlotKind } }>): string | null {
  return rounds.some((round) => playsKnockoutRounds(round.slot.slotKind)) ? null : 'it plays no knockout round';
}

/** Whether a game is a play-in's, played in a PLAY_IN slot to fill the bracket's seats (#2369). */
export function isPlayInGame(game: Pick<SportEventRoundMatchResults, 'slot'>): boolean {
  return game.slot.slotKind === SlotKind.PLAY_IN;
}

/** An event's games played in knockout rounds (`playsKnockoutRounds`, #2241): its group matchdays' and third-place play-off's left out. */
export function knockoutGames<Game extends Pick<SportEventRoundMatchResults, 'slot'>>(games: readonly Game[]): Game[] {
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
  bracket: readonly SportEventRoundMatchResults[],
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
  const firstRound = openingRoundNumber(bracket);
  /** The round a team first lost in: a semifinal's loser plays on in the third-place game, and its semifinal is still where it went out. */
  const lostIn = new Map<string, number>([...withdrawn].map((sportEventParticipantId) => [sportEventParticipantId, firstRound]));
  /** A game the losers of earlier games play (a third-place game), with the round that sends them: only a team that lost in that round plays it. */
  const loserFedFrom = new Map<string, number>(bracket.flatMap((match) => (match.loserAdvancesToMatchId === null ? [] : [[match.loserAdvancesToMatchId, match.roundNumber] as const])));
  const completed = new Set<string>();
  for (const match of [...bracket].sort((left, right) => left.roundNumber - right.roundNumber)) {
    const winnerSide = winningSide(match);
    if (match.status !== MatchStatus.COMPLETED || winnerSide === null) continue;
    completed.add(match.id);
    const winner = winnerSide.sportEventParticipantId;
    const loser = opposingSideOf(match, winnerSide.sideNumber).sportEventParticipantId;
    if (winner !== null) {
      const byRound = wins.get(winner) ?? new Map<number, string | null>();
      byRound.set(match.roundNumber, loser);
      wins.set(winner, byRound);
    }
    if (loser !== null && !lostIn.has(loser)) lostIn.set(loser, match.roundNumber);
  }

  const scored = new Map<string, ScoredBracketPick>();
  let points = 0;
  let pendingPoints = 0;
  let correctPickCount = 0;
  for (const pick of picks) {
    const roundNumber = roundByMatchId.get(pick.sportEventRoundMatchId);
    if (roundNumber === undefined) continue;
    const fedFromRound = loserFedFrom.get(pick.sportEventRoundMatchId);
    const roundValue = fedFromRound === undefined ? coveredRoundPoints(settings, rounds, roundNumber) : losersGamePoints(settings, rounds, fedFromRound);
    const team = pickedTeamOf(holderOf(pick), bracket, fedSeats);
    const beaten = team === null ? undefined : wins.get(team);
    const lostRound = team === null ? undefined : lostIn.get(team);
    // A game losers play: its team is out of it by going out earlier, by winning the round that
    // sends its losers on, or by the game being over without its win.
    const outOfLosersGame = fedFromRound !== undefined && team !== null
      && ((lostRound !== undefined && lostRound < fedFromRound) || beaten?.has(fedFromRound) === true || completed.has(pick.sportEventRoundMatchId));
    if (team !== null && beaten?.has(roundNumber)) {
      const earned = roundValue + upsetBonusFor(
        settings.upsetBonusPerSeed,
        seedOf.get(team) ?? null,
        seedOf.get(beaten.get(roundNumber) ?? '') ?? null,
      );
      scored.set(pick.sportEventRoundMatchId, { outcome: PickOutcome.CORRECT, points: earned });
      points += earned;
      correctPickCount += 1;
    } else if (fedFromRound !== undefined ? outOfLosersGame : lostRound !== undefined && lostRound <= roundNumber) {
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
export function bracketFinal(bracket: readonly SportEventRoundMatchResults[]): SportEventRoundMatchResults | null {
  // A bracket contest's: its final is where its links end (#3722).
  const finalRounds = finalRoundsOfMatches(bracket, null);
  const finals = bracket.filter((match) => finalRounds.has(match.roundNumber));
  return soleItem(finals) ?? null;
}

/**
 * The bracket's tiebreaker game (#2048): the game its final's slot names as its tiebreaker, which
 * the slot rule makes the championship once it is scheduled. Null while that slot names none of
 * the final's round.
 */
export function bracketTiebreakerGame(bracket: readonly SportEventRoundMatchResults[]): SportEventRoundMatchResults | null {
  // A bracket contest's: its final is where its links end (#3722).
  const finalRounds = finalRoundsOfMatches(bracket, null);
  return slotTiebreakerGame(bracket.filter((match) => finalRounds.has(match.roundNumber)));
}

/** The tiebreaker game's combined score, both teams together, once it is played: what the tiebreaker guesses. */
export function finalTotalPoints(bracket: readonly SportEventRoundMatchResults[]): number | null {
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
  return sorted.map(({ standing }, index) => ({ ...standing, ...itemAt(ranks, index, 'rank') }));
}
