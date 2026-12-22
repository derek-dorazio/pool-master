/**
 * Where each fact a root admin may override lives on a Game, for the override actions (#3281):
 * each fact's value read from the bracket and written through the fact's own owner writer, the
 * one the admin's entry uses. A kickoff through `writeAdminGameKickoff`, a side's period scores
 * and its final score through the match results' one-side writes. Built once, in the events assembly.
 */
import type { SlotStatusState, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, gameKickoffWithPrecisionOf, ProviderSyncKind, type AdminOverrideRecord, type SportEventRoundMatch, type SportEventRoundMatchGame } from '@poolmaster/shared/domain';
import type { AdminOverrideFactAccesses, AdminOverrideFactReadsByFact, AdminOverrideWhere } from '../admin-overrides/admin-override-actions';
import { sideFinalChangeOf, sidePeriodScoresChangeOf, type MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { settledSlotsOf, type ResultChange, type SettledSlotCorrectionsDeps } from '../scoring-families/settled-slot-corrections';
import { SportEventError } from './errors';
import { writeAdminGameKickoff, type GameKickoffWriterDeps } from './game-kickoff-writer';
import { sideFinalScoreOf, sidePeriodScoresOf } from '../admin-overrides/fact-policies';

/** What the facts' reads need: the brackets, and the slots and squares contests a change leaves settled. Repositories alone. */
export interface AdminOverrideFactReadDeps extends Pick<SettledSlotCorrectionsDeps, 'slots' | 'contests'> {
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'>;
}

export interface AdminOverrideFactAccessDeps extends GameKickoffWriterDeps, AdminOverrideFactReadDeps {
  results: Pick<MatchResultService, 'saveSidePeriodScores' | 'saveSideFinal'>;
}

/** The override's Game in its event's bracket. An override's Game goes only with the override, so a miss is a broken read. */
async function gameOf(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, override: AdminOverrideRecord): Promise<{ match: SportEventRoundMatch; game: SportEventRoundMatchGame }> {
  for (const match of await deps.matches.findBySportEvent(override.sportEventId)) {
    const game = match.games.find((each) => each.id === override.gameId);
    if (game !== undefined) return { match, game };
  }
  throw new SportEventError(`Sport event ${override.sportEventId} has no Game ${override.gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
}

/**
 * Each override with its Game in its event's bracket: the brackets of all their events in one
 * read. An override's Game goes only with the override, so a miss is a broken row, which fails
 * the read rather than answering for every override it reads.
 */
async function gamesOf(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, overrides: readonly AdminOverrideWhere[]): Promise<{ override: AdminOverrideWhere; match: SportEventRoundMatch; game: SportEventRoundMatchGame }[]> {
  if (overrides.length === 0) return [];
  const matches = await deps.matches.findBySportEvents([...new Set(overrides.map((override) => override.sportEventId))]);
  const gameById = new Map(matches.flatMap((match) => match.games.map((game) => [game.id, { match, game }] as const)));
  return overrides.map((override) => {
    const found = gameById.get(override.gameId);
    if (found === undefined) throw new Error(`Override ${override.id} names Game ${override.gameId}, which sport event ${override.sportEventId} does not hold.`);
    return { override, ...found };
  });
}

/** The side an override of one side's value is about. The database pairs these facts with a side result (a CHECK), so one with no side is a broken row. */
function sideOf(override: Pick<AdminOverrideRecord, 'id' | 'sideNumber'>): number {
  if (override.sideNumber === null) throw new Error(`Admin override ${override.id} of a side's value names no side of its Game.`);
  return override.sideNumber;
}

/**
 * The settled slot a change to each override's value leaves behind, by override id (null for
 * none): the brackets in one read, then what the write would change (`changeOf`, the writer's own
 * rule) answered for them all by the one settled rule (`settledSlotsOf`), in two reads at most.
 */
async function settledSlotsOfChanges(deps: AdminOverrideFactReadDeps, overrides: readonly AdminOverrideWhere[], changeOf: (match: SportEventRoundMatch, gameId: string) => ResultChange | null): Promise<ReadonlyMap<string, SlotStatusState | null>> {
  const changing = (await gamesOf(deps, overrides)).flatMap(({ override, match, game }) => {
    const change = changeOf(match, game.id);
    return change === null ? [] : [{ override, match, change }];
  });
  const settled = await settledSlotsOf(deps, changing.map(({ change }) => change));
  const slotOf = new Map(changing.map(({ override, match }, index) => [override.id, settled[index]?.find((slot) => slot.seasonSlotId === match.slot.seasonSlotId) ?? null] as const));
  // Every override asked is answered, a null for one whose write changes nothing settled.
  return new Map(overrides.map((override) => [override.id, slotOf.get(override.id) ?? null] as const));
}

/** The settled slot a write to the Game's value leaves behind, from the bracket a read already holds: the same rule as `settledSlotsOfChanges`. */
async function settledSlotOfChange(deps: AdminOverrideFactReadDeps, change: ResultChange | null, match: SportEventRoundMatch): Promise<SlotStatusState | null> {
  if (change === null) return null;
  const [settled] = await settledSlotsOf(deps, [change]);
  return settled?.find((slot) => slot.seasonSlotId === match.slot.seasonSlotId) ?? null;
}

/**
 * Each fact's reads for many overrides at once (#3349): what each holds now, and the settled slot a
 * change to it leaves behind, each in a fixed number of reads however many overrides. Built from
 * the repositories alone, so the Findings page's offered actions can be built before the findings
 * service; the fact accesses read through the same functions.
 */
export function createAdminOverrideFactReads(deps: AdminOverrideFactReadDeps): AdminOverrideFactReadsByFact {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, match, game }) => [override.id, gameKickoffWithPrecisionOf(game, match)] as const)),
      // A kickoff settles nothing: contests settle on results.
      settledSlotsOf: (overrides) => Promise.resolve(new Map(overrides.map((override) => [override.id, null] as const))),
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, game }) => [override.id, sidePeriodScoresOf(game, sideOf(override))] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfChanges(deps, overrides, sidePeriodScoresChangeOf),
    },
    [AdminOverrideFact.GAME_SIDE_SCORE]: {
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, game }) => [override.id, sideFinalScoreOf(game, sideOf(override))] as const)),
      settledSlotsOf: (overrides) => settledSlotsOfChanges(deps, overrides, sideFinalChangeOf),
    },
  };
}

export function createAdminOverrideFactAccesses(deps: AdminOverrideFactAccessDeps): AdminOverrideFactAccesses {
  const reads = createAdminOverrideFactReads(deps);
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      ...reads[AdminOverrideFact.GAME_KICKOFF],
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        // A kickoff settles nothing: contests settle on results.
        return { value: gameKickoffWithPrecisionOf(game, match), settledSlot: () => Promise.resolve(null) };
      },
      write: async (override, kickoff, source, at) => {
        const { match, game } = await gameOf(deps, override);
        await writeAdminGameKickoff(deps, { sportEventId: override.sportEventId, match, game }, kickoff, source, at);
      },
      // A kickoff comes with its league's game slate, which no event's Sync now runs; it is fill-only, so no removal waits on the feed.
      syncKinds: [],
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      ...reads[AdminOverrideFact.GAME_PERIOD_SCORES],
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return { value: sidePeriodScoresOf(game, sideOf(override)), settledSlot: () => settledSlotOfChange(deps, sidePeriodScoresChangeOf(match, game.id), match) };
      },
      write: async (override, periods, source) => {
        // The side's periods of play as a whole; its shoot-out is the final's, and the write keeps it.
        await deps.results.saveSidePeriodScores(override.sportEventId, override.gameId, sideOf(override), periods ?? [], source);
      },
      syncKinds: [ProviderSyncKind.SCORES],
    },
    [AdminOverrideFact.GAME_SIDE_SCORE]: {
      ...reads[AdminOverrideFact.GAME_SIDE_SCORE],
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return { value: sideFinalScoreOf(game, sideOf(override)), settledSlot: () => settledSlotOfChange(deps, sideFinalChangeOf(match, game.id), match) };
      },
      write: async (override, final, source) => {
        await deps.results.saveSideFinal(override.sportEventId, override.gameId, sideOf(override), final, source);
      },
      syncKinds: [ProviderSyncKind.SCORES],
    },
  };
}
