/**
 * One entry's bracket as its opened leaderboard row draws it (#4096): every game with the teams
 * really on it, the teams the entry's own picks put there, and its pick with how it came out. It
 * scores nothing: the outcomes come with the picks, worked out with the live board or saved by the
 * settle.
 *
 * Don't use for: the pick screen, which also says what may still be picked (`PredictionService`).
 */
import type { MatchSideOutcome, PickOutcome, SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { finalRoundsOfMatches } from '@poolmaster/shared/domain';
import type { BracketTeam } from '@poolmaster/shared/db';
import { pickedTeamOf, predictedOn, resolveBracketPicks, type BracketPick } from '../scoring-families/head-to-head/bracket-picks';
import { PickHolderKind } from '../scoring-families/head-to-head/pick-holder';
import type { BracketGames } from './bracket-standings';

/** A bracket pick and how it stands. */
export interface ShownBracketPick extends BracketPick {
  outcome: PickOutcome;
  /** What it earned, any upset bonus included; null while PENDING. */
  points: number | null;
}

/** One side of a game: who is really on it, and who the entry's picks put there. */
export interface BracketSheetSide {
  sideNumber: number;
  /** How the side came out of the game: the side that WON names the team that beat a wrong pick. */
  outcome: MatchSideOutcome;
  team: BracketTeam | null;
  predictedTeam: BracketTeam | null;
  /** The play-in-fed seat the picks put there, with the teams that may come through it; null on every other side. */
  predictedFedSeat: { seasonSeatId: string; seedNumber: number | null; candidates: Array<{ name: string }> } | null;
}

/** One game of the sheet. */
export interface BracketSheetGame {
  match: SportEventRoundMatchStructure;
  isFinal: boolean;
  sides: BracketSheetSide[];
  pick: ShownBracketPick | null;
}

/** The entry's sheet over the contest's covered games, in round then match order. */
export function bracketSheetOf(bracket: BracketGames, picks: readonly ShownBracketPick[]): BracketSheetGame[] {
  const { games, matches, teams, seedOf, withdrawn, fedSeats, reseedByes } = bracket;
  const { sides, kept } = resolveBracketPicks(games, picks, seedOf, withdrawn, fedSeats, reseedByes);
  const pickOf = new Map(kept.map((pick) => [pick.sportEventRoundMatchId, pick]));
  const teamById = new Map(teams.map((team) => [team.id, team]));
  const teamOf = (rowId: string | null) => (rowId === null ? null : teamById.get(rowId) ?? null);
  const nameOfParticipant = new Map(teams.map((team) => [team.participantId, team.name]));
  const finalRounds = finalRoundsOfMatches([...games], null);
  return [...games]
    .sort((left, right) => left.roundNumber - right.roundNumber || left.matchNumber - right.matchNumber)
    .map((match) => ({
      match,
      isFinal: finalRounds.has(match.roundNumber),
      sides: [...match.sides].sort((left, right) => left.sideNumber - right.sideNumber).map(({ sideNumber, outcome, sportEventParticipantId }) => {
        const predicted = predictedOn(sides.get(match.id), sideNumber);
        const fedSeat = predicted?.kind === PickHolderKind.FED_SEAT ? fedSeats.find((seat) => seat.seasonSeatId === predicted.seasonSeatId) : undefined;
        return {
          sideNumber,
          outcome,
          team: teamOf(sportEventParticipantId),
          // A fed seat's team is the one that came through it, once its play-in is final (10h.2f.2).
          predictedTeam: predicted === null ? null : teamOf(pickedTeamOf(predicted, matches, fedSeats)),
          predictedFedSeat: fedSeat === undefined ? null : {
            seasonSeatId: fedSeat.seasonSeatId,
            seedNumber: fedSeat.seed,
            candidates: fedSeat.candidateParticipantIds.flatMap((participantId) => { const name = nameOfParticipant.get(participantId); return name === undefined ? [] : [{ name }]; }),
          },
        };
      }),
      pick: pickOf.get(match.id) ?? null,
    }));
}
