

/**
 * What one pick, or one side of an entry's predicted game, holds: a team (its field row), or a
 * play-in-fed seat (its Season seat), whichever team comes through it. Compared by `sameHolder`.
 */
import { PickHolderKind } from '@poolmaster/shared/domain';

export type PickHolder =
  | { kind: typeof PickHolderKind.TEAM; participantId: string }
  | { kind: typeof PickHolderKind.FED_SEAT; seasonSeatId: string };

/** A game pick's two ways of naming its team, as a pick row or a saved pick holds them. */
export interface PickTeamColumns {
  sportEventParticipantId: string | null;
  fedSeasonSeatId: string | null;
}

/** What a pick names. The database holds exactly one of its team and its fed seat, so a pick with neither is a broken invariant, thrown. */
export function holderOf(pick: PickTeamColumns): PickHolder {
  if (pick.fedSeasonSeatId !== null) return { kind: PickHolderKind.FED_SEAT, seasonSeatId: pick.fedSeasonSeatId };
  if (pick.sportEventParticipantId === null) throw new Error('A pick names neither a team nor a fed seat.');
  return teamHolder(pick.sportEventParticipantId);
}

/** The id a holder names: a team's field row, or a fed seat's Season seat (two tables' ids, never a built key). */
export function holderIdOf(holder: PickHolder): string {
  return holder.kind === PickHolderKind.TEAM ? holder.participantId : holder.seasonSeatId;
}

/** The two columns a holder is saved as: the inverse of `holderOf`, so exactly one is set. */
export function columnsOf(holder: PickHolder): PickTeamColumns {
  return holder.kind === PickHolderKind.TEAM
    ? { sportEventParticipantId: holder.participantId, fedSeasonSeatId: null }
    : { sportEventParticipantId: null, fedSeasonSeatId: holder.seasonSeatId };
}

/** A team as a holder. */
export function teamHolder(participantId: string): PickHolder {
  return { kind: PickHolderKind.TEAM, participantId };
}

/** Whether two holders name the same team or the same seat. */
export function sameHolder(left: PickHolder | null, right: PickHolder | null): boolean {
  if (left === null || right === null) return false;
  if (left.kind === PickHolderKind.TEAM) return right.kind === PickHolderKind.TEAM && right.participantId === left.participantId;
  return right.kind === PickHolderKind.FED_SEAT && right.seasonSeatId === left.seasonSeatId;
}

/**
 * The side of a game a pick is on (#3843): the side whose holder, as the entry's picks put it
 * there, the pick names; undefined while it is on neither. What a screen or an email shows a pick
 * by, and the pick's `sideNumber` in the API.
 */
export function pickedSideOf<Side extends { pickHolder: PickHolder | null }>(sides: readonly Side[], pick: PickTeamColumns): Side | undefined {
  const holder = holderOf(pick);
  return sides.find((side) => sameHolder(side.pickHolder, holder));
}

/** One of an entry's picks as `reachedByPickOutcomeOf` reads it: its game's round, what it names, and how it stands as its reader is shown it. */
export interface RoundPickOutcome<Outcome> {
  roundNumber: number;
  holder: PickHolder;
  outcome: Outcome | null;
}

/**
 * How the entry's own pick that sent a holder on to a game's side stands (#3847): the outcome of
 * its pick of that holder in the knockout round before the game's, which is what put the holder
 * on the side. `knockoutRounds` are the bracket's knockout rounds by number, lowest first
 * (`bracketRoundNumbers`): a third-place game has a round number of its own and is no round of
 * the bracket, so the final looks past it to the semifinals. Null on an open side, and where no
 * pick of the knockout round before names the holder (a first round, a bye, a game that is not in
 * a knockout round, which is where a game's losers go). It reads only the picks it is given, so
 * it shows what their reader is shown and no more.
 */
export function reachedByPickOutcomeOf<Outcome>(
  picks: readonly RoundPickOutcome<Outcome>[],
  knockoutRounds: readonly number[],
): (roundNumber: number, holder: PickHolder | null) => Outcome | null {
  return (roundNumber, holder) => {
    const at = knockoutRounds.indexOf(roundNumber);
    const roundBefore = at > 0 ? knockoutRounds[at - 1] : undefined;
    if (roundBefore === undefined) return null;
    return picks.find((pick) => pick.roundNumber === roundBefore && sameHolder(pick.holder, holder))?.outcome ?? null;
  };
}
