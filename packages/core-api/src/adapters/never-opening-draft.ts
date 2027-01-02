/**
 * The one rule for a draft contest that can never open (#1161, #1217), as a Prisma filter: what
 * the league's current contests leave out and what a championship year's close ignores (#2021).
 * Slice 16 (#2015) replaces its body with its one cutoff rule; every reader keeps calling it.
 */

import type { Prisma } from '@prisma/client';
import { ContestStatus, FINISHED_SPORT_EVENT_STATUSES } from '@poolmaster/shared/domain';
import type { ContestTypeDefinitionReader } from '@poolmaster/shared/db';
import { slotLockedWhere } from './prisma-lock';

/**
 * A draft past every cutoff: one with an event finished or cancelled, which is past every cutoff,
 * and one whose covered slot's lock has passed (#2013, #3078), since a locked slot cannot be
 * removed. Only a contest played on one Game (`playedOnOneGame`), with that Game named, closes
 * later, as `contestCutoff` says.
 *
 * Every reader asks for one league's contests, and each slot test names that league again (#2272).
 * It changes no answer, since a contest's covered slots are its own, but Postgres runs each test
 * once for the whole read and hashes what it finds: unscoped, that was every contest's covered
 * slots in every league (160 to 220 ms on 100,000 contests); scoped, it is this league's few
 * hundred, reached through the contests' league index (8 ms).
 */
export function neverOpeningDraft(now: Date, leagueId: string, typeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>): Prisma.ContestWhereInput {
  const oneGameTypes = typeDefinitions.allDefinitions().filter((definition) => definition.playedOnOneGame).map((definition) => definition.code);
  const ofLeague = { contest: { leagueId } };
  return {
    status: ContestStatus.DRAFT,
    OR: [
      { seasonSlots: { some: { ...ofLeague, seasonSlot: { eventSlot: { sportEvent: { status: { in: [...FINISHED_SPORT_EVENT_STATUSES] } } } } } } },
      // A covered slot locked (#3078): not cancelled and past its stored lock, whatever the feed
      // says of its status or start. A test slot locks the same way, from its own start.
      {
        seasonSlots: { some: { ...ofLeague, seasonSlot: slotLockedWhere(now) } },
        NOT: { contestType: { in: oneGameTypes }, squaresGame: { isNot: null } },
      },
    ],
  };
}
