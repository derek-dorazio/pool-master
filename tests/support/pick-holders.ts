/**
 * What a game pick names, as a test sends and reads it (#3847): a team by its field row, or a
 * play-in-fed seat by its Season seat. A test that plays a screen sends back a side's own
 * `pickHolder`; these are for a test that knows only the row or the seat.
 */
import type { PickHolderDto } from '@poolmaster/shared/dto';

/** A team as a pick names it. */
export function teamHolder(sportEventParticipantId: string): PickHolderDto {
  return { kind: 'TEAM', sportEventParticipantId };
}

/** A play-in-fed seat as a pick names it. */
export function seatHolder(seasonSeatId: string): PickHolderDto {
  return { kind: 'FED_SEAT', seasonSeatId };
}

/** The field row of the team a pick names; null with no pick, and for a pick of a fed seat. */
export function pickedTeamRow(pick: { holder: PickHolderDto } | null | undefined): string | null {
  return pick?.holder.kind === 'TEAM' ? pick.holder.sportEventParticipantId : null;
}
