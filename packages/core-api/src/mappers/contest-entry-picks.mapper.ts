/**
 * ContestEntryPick mappers — persistence row → domain pick.
 *
 * The Prisma row is the pick's raw persistence shape (nullable optional
 * columns, Date timestamps). A pick's tier and price are its field row's,
 * never the pick's (#2361).
 */

import type { SeasonTeamPick } from '@poolmaster/shared/db';
import type { ContestEntryPick } from '@poolmaster/shared/domain';

/**
 * Shape of the Prisma row read by `prisma.contestEntryPick.findUnique` /
 * `findMany` / `create`.
 */
export interface ContestEntryPickRow {
  id: string;
  entryId: string;
  sportEventParticipantId: string;
  isAutoPicked: boolean;
  lineupSlot: number | null;
  pickSequence: number | null;
  pickedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** What the rows of the two pick tables share. */
function mapPickFacts(row: Omit<ContestEntryPickRow, 'sportEventParticipantId'>): Omit<ContestEntryPick, 'sportEventParticipantId'> {
  return {
    id: row.id,
    entryId: row.entryId,
    isAutoPicked: row.isAutoPicked,
    lineupSlot: row.lineupSlot ?? undefined,
    pickSequence: row.pickSequence ?? undefined,
    pickedAt: row.pickedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Domain-shape ContestEntryPick (no DTO, used by service-internal code). */
export function mapContestEntryPickRowToDomain(row: ContestEntryPickRow): ContestEntryPick {
  return { ...mapPickFacts(row), sportEventParticipantId: row.sportEventParticipantId };
}

/** A whole-Season contest's pick (#2971), of a Season team. */
export function mapSeasonTeamPickRowToDomain(row: Omit<ContestEntryPickRow, 'sportEventParticipantId'> & { sportLeagueSeasonTeamId: string }): SeasonTeamPick {
  return { ...mapPickFacts(row), sportLeagueSeasonTeamId: row.sportLeagueSeasonTeamId };
}
