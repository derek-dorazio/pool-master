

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
