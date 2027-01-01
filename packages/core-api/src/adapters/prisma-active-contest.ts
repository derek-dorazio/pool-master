/**
 * The contests owner's filters on contests, for the reads of other owners' rows that a contest covers:
 * which contests are still played, which cover a Season slot, and which still read box scores. A
 * Season slot is covered through its `contestSlots`.
 */
import type { Prisma } from '@prisma/client';
import type { ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, ContestStatus, playerPickContestTypes } from '@poolmaster/shared/domain';

/** A contest open or live: one whose covered slots' starts still matter. */
export const ACTIVE_CONTEST: Prisma.ContestWhereInput = { status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] } };

/**
 * A Season slot a contest in one of `statuses` covers.
 * Don't use for: which contests cover it (`SportEventContestReader`).
 */
export function slotCoveredByContestIn(statuses: readonly ContestStatus[]) {
  return { contestSlots: { some: { contest: { status: { in: [...statuses] } } } } } satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
}

/**
 * A Season slot an open or live contest covers.
 * Don't use for: which contests cover it (`SportEventContestReader`).
 */
export const ACTIVELY_COVERED_SLOT = { contestSlots: { some: { contest: ACTIVE_CONTEST } } } satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;

/**
 * A Season slot covered by a contest picking players whose box scores are still read: open or live, or
 * settled (`endsAt` is when it settled) at or after the league's correction window opened.
 * Don't use for: any other question of a contest's status (`ACTIVELY_COVERED_SLOT`).
 */
export function slotReadingBoxScoresWhere(typeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>, correctionsSince: Date) {
  return {
    contestSlots: {
      some: {
        contest: {
          contestType: { in: playerPickContestTypes(typeDefinitions.allDefinitions()) },
          OR: [ACTIVE_CONTEST, { status: ContestStatus.COMPLETED, endsAt: { gte: correctionsSince } }],
        },
      },
    },
  } satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
}
