/**
 * The one pick an entry has on the slot its contest's pages open on (#4380), for the viewer's own
 * rows of the entry list and their own entry: a survivor entry's team of the week. The picks and who
 * they stand for are their owner's join (`GamePicks`), as the pick screen and the boards read them.
 */
import { currentCoveredSlot, isPredictionContestType, standingPicks, type ContestWithDraw } from '@poolmaster/shared/domain';
import type { SportLeagueParticipantRepository } from '@poolmaster/shared/db';
import type { ContestEntrySummaryDto } from '@poolmaster/shared/dto';
import type { GamePicks } from '../contest-entry-picks/game-picks';
import { weeklySeasonTeamPicks } from '../scoring-families/head-to-head/game-picks';
import { getPredictionEngine } from '../selections/prediction-engines/registry';

export interface EntryCurrentPickDeps {
  gamePicks: Pick<GamePicks, 'findInSeasonSlots'>;
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
}

export type EntryCurrentPick = NonNullable<ContestEntrySummaryDto['currentPick']>;

/**
 * Each entry's one pick on the slot the contest's pages open on (`currentCoveredSlot`), by entry id,
 * submitted or still a draft; no key for an entry with none there. A pick voided because its game was
 * postponed or moved is none. Empty, with nothing read, in a contest whose entries do not have one
 * pick a slot (`onePickPerRound`).
 *
 * It hides nothing: ask it only for the viewer's own entries.
 *
 * Loads: those entries' picks on that one slot, then the picked teams' names. The same statements
 * however many entries.
 * Don't use for: how a pick stands, or another team's (`ContestEntryStandingService`), or the games
 * a pick screen lists (`PredictionService`).
 */
export async function currentPicksOf(
  deps: EntryCurrentPickDeps,
  contest: Pick<ContestWithDraw, 'typeDefinition' | 'coveredSlots'>,
  ownEntryIds: readonly string[],
  now: Date,
): Promise<ReadonlyMap<string, EntryCurrentPick>> {
  if (ownEntryIds.length === 0 || !isPredictionContestType(contest.typeDefinition)) return new Map();
  if (!getPredictionEngine(contest.typeDefinition.code).onePickPerRound) return new Map();
  const slot = currentCoveredSlot(contest.coveredSlots, now);
  if (slot === undefined) return new Map();
  const stored = await deps.gamePicks.findInSeasonSlots(ownEntryIds, [slot.seasonSlotId]);
  const picks = weeklySeasonTeamPicks(standingPicks(stored));
  const participants = picks.length === 0 ? [] : await deps.participants.findByIds([...new Set(picks.map((pick) => pick.participantId))]);
  const participantById = new Map(participants.map((participant) => [participant.id, participant]));
  return new Map(picks.flatMap((pick) => {
    const team = participantById.get(pick.participantId);
    // A team deleted between the reads took its pick with it.
    return team === undefined ? [] : [[pick.contestEntryId, { contestSeasonSlotId: slot.contestSeasonSlotId, team: team.name, teamShortName: team.shortName ?? null }] as const];
  }));
}

/** One entry's pick the same way, for its own detail: null for an entry with none there, and with no `ownEntryId`, another team's entry, for which nothing is read. */
export async function currentPickOf(deps: EntryCurrentPickDeps, contest: Parameters<typeof currentPicksOf>[1], ownEntryId: string | null, now: Date): Promise<EntryCurrentPick | null> {
  if (ownEntryId === null) return null;
  return (await currentPicksOf(deps, contest, [ownEntryId], now)).get(ownEntryId) ?? null;
}
