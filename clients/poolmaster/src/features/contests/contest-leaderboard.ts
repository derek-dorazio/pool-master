/**
 * The contest leaderboard's client-side derivations (#110, #112).
 *
 * The response carries no view model: `entries` are standings whose `picks` are *pointers*
 * into `participants` (the event's own canonical field rows), and no score is preformatted.
 * Everything below is the join and the shaping that follows from that, kept out of the
 * component so each branch is unit-testable on its own.
 *
 * What is deliberately NOT here: anything a scoring family decides — its columns and its cells.
 * The response names the shown event's scoring family, and `SCORING_FAMILY_UI` answers for that
 * family (#606), unless the contest's scoring definition scores something else (a Clutch Card's
 * players), when that definition's own board answers. An entry's total is one number in every
 * family (#695), read through the response's scoring definition.
 */

import { displayString } from '@poolmaster/contract/display-strings';
import type { ApiErrorCode, RoundName } from '@poolmaster/contract';
import type { ContestEntryEventResultDto, ContestEntryStandingDto, ContestLeaderboardResponse } from '@/lib/api';
import { hasErrorCode } from '@/lib/errors';
import {
  formatCurrentRoundLabel,
} from './contest-leaderboard-rounds';
import { getLeaderboardUi } from './scoring-family-ui/registry';
import type {
  LeaderboardDetailCell,
  LeaderboardContext,
  LeaderboardDetailColumn,
  LeaderboardFootnote,
} from './scoring-family-ui/types';

/** One participant row under an entry. Every score is already formatted; null renders as a dash. */
export interface LeaderboardPickRow {
  pickId: string;
  /** The participant's own position in the event (T5 for ties), not the entry's. */
  position: string | null;
  participantName: string;
  /** The worst `M - N` scored picks: present on the page, struck through, out of the total. */
  isDropped: boolean;
  /** The participant's score in this contest: what the entry's total sums. */
  total: string | null;
  /** One cell per entry of the view's `detailColumns`, in that order. */
  detailCells: LeaderboardDetailCell[];
  /** The line under the name while the entry's Stats switch is on. Absent where the family has none. */
  statLine?: string;
}

/** One event's result for an entry in a contest of several events (#713), its total formatted. */
export interface LeaderboardEventResult extends Pick<ContestEntryEventResultDto, 'sportEventId' | 'position' | 'displayPosition'> {
  total: string | null;
}

/** One entry's block: its own standing (rank 1 best, null while unscored), then its participants. */
export interface LeaderboardEntryRow extends Pick<ContestEntryStandingDto, 'entryId' | 'entryName' | 'squadId' | 'squadName' | 'position' | 'displayPosition'> {
  total: string | null;
  /** The entry's result in each event it submitted and that has been revealed, in contest order. */
  events: LeaderboardEventResult[];
  picks: LeaderboardPickRow[];
}

export interface LeaderboardView {
  /** The scoring family's columns after the total. */
  detailColumns: LeaderboardDetailColumn[];
  /** The scoring family's note under the board, or null when its cells need none. */
  footnote: LeaderboardFootnote | null;
  currentRoundLabel: string | null;
  entries: LeaderboardEntryRow[];
  /** Whether the board has entries and none is scored yet: each shows tied 1st at 0 (#1768). */
  isUnscored: boolean;
}

/** A round by number, until the event's rounds and their slots load. */
const numberedRound: RoundName = (roundNumber) => displayString('word.roundNumber', { n: roundNumber });

/**
 * The whole view, in the order the server ranked it — `entries` arrives best-first and is
 * never re-sorted here, because position and its tie-aware `displayPosition` were decided
 * server-side against the scoring definition's direction.
 */
export function buildLeaderboardView(
  response: ContestLeaderboardResponse,
  context?: LeaderboardContext,
  {
    roundName = numberedRound,
  }: {
    /** What the shown event's rounds are called, by their slots (#2006); numbered until they load. */
    roundName?: RoundName;
  } = {},
): LeaderboardView {
  // The shown event's family and sport, as the API names them.
  const family = getLeaderboardUi(response.scoringDefinitionId, response).leaderboard(response, response.sport, context);
  const participantsById = new Map(
    response.participants.map((participant) => [participant.id, participant]),
  );

  // #1768, #2632 — live before the first score the API places every entry level, sharing 1st
  // at the level score; the board reads its places as they come.
  const isUnscored = response.standsLevel;
  const entries = response.entries.map((entry) => ({
    entryId: entry.entryId,
    entryName: entry.entryName,
    squadId: entry.squadId,
    squadName: entry.squadName,
    position: entry.position,
    displayPosition: entry.displayPosition,
    total: entry.totalScoreText,
    events: entry.events.map((event) => ({
      sportEventId: event.sportEventId,
      position: event.position,
      displayPosition: event.displayPosition,
      total: event.totalScoreText,
    })),
    picks: entry.picks.flatMap((pick) => {
      const participant = participantsById.get(pick.sportEventParticipantId);
      // A pick is a pointer into `participants`; one that does not resolve has no participant
      // to name and no scores to show, so there is no row to render rather than a blank line.
      if (!participant) {
        return [];
      }
      return [{
        pickId: pick.pickId,
        position: participant.standing?.displayPosition ?? null,
        participantName: participant.participant.name,
        isDropped: pick.isDropped,
        ...family.pickDetail(entry.entryId, pick, participant),
      }];
    }),
  }));

  return {
    detailColumns: family.detailColumns,
    footnote: family.footnote,
    currentRoundLabel: formatCurrentRoundLabel(response.currentRound, roundName),
    entries,
    isUnscored,
  };
}

/**
 * The refusals a contest leaderboard can meet, the roster and the bracket board alike: a second
 * read gives the same answer, so the board says why instead of offering Retry.
 */
export const LEADERBOARD_REFUSAL_CODES: readonly ApiErrorCode[] = [
  'CONTEST_LEADERBOARD_PICKS_HIDDEN',
  'LEAGUE_MEMBERSHIP_REQUIRED',
  'LEAGUE_MEMBERSHIP_INACTIVE',
];

/** The refusal a failed board read met; undefined for a failure another read may get past. */
export function leaderboardRefusalOf(error: unknown): ApiErrorCode | undefined {
  return LEADERBOARD_REFUSAL_CODES.find((code) => hasErrorCode(error, code));
}
