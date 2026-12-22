/**
 * Where each fact a root admin may override lives, for the override actions (#3281, #3286): each
 * fact's value read from its owner's rows and written through the fact's own owner writer, the one
 * the admin's entry uses. A kickoff through `writeAdminGameKickoff`, a side's period scores and its
 * final score through the match results' one-side writes, a field row's ranking, seed, odds and status through the
 * field's hand writes. Built once, in the events assembly.
 */
import type { SportEventParticipantRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { AdminOverrideFact, gameKickoffWithPrecisionOf, ProviderSyncKind, type AdminOverrideRecord, type SportEventParticipant, type SportEventRoundMatch, type SportEventRoundMatchGame } from '@poolmaster/shared/domain';
import type { AdminOverrideFactAccess, AdminOverrideFactAccesses, AdminOverrideWhere } from '../admin-overrides/admin-override-actions';
import type { SportEventParticipantService } from './sport-event-participant-service';
import type { FieldRowNumberColumn } from './field-row-facts';
import type { MatchResultService } from '../scoring-families/head-to-head/match-result-service';
import { SportEventError } from './errors';
import { writeAdminGameKickoff, type GameKickoffWriterDeps } from './game-kickoff-writer';
import { sideFinalScoreOf, sidePeriodScoresOf } from '../admin-overrides/fact-policies';

export interface AdminOverrideFactAccessDeps extends GameKickoffWriterDeps {
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'>;
  results: Pick<MatchResultService, 'saveSidePeriodScores' | 'sidePeriodScoresSettledSlot' | 'saveSideFinal' | 'sideFinalSettledSlot'>;
  /** A field row's facts are read from its row, many in one read. */
  fieldRows: Pick<SportEventParticipantRepository, 'findByIds'>;
  /** And written through the field's hand writes. */
  field: Pick<SportEventParticipantService, 'writeNumberValue' | 'writeStatus' | 'requireEvent'>;
}

/** An override of a fact of a Game, or of a side of one: what the bracket is read by. */
/** The facts of a Game or of one side of it. */
type GameFact = typeof AdminOverrideFact.GAME_KICKOFF | typeof AdminOverrideFact.GAME_PERIOD_SCORES | typeof AdminOverrideFact.GAME_SIDE_SCORE;
type GameOverride = AdminOverrideRecord<GameFact>;
type GameWhere = AdminOverrideWhere<GameFact>;

/** The override's Game in its event's bracket. An override's Game goes only with the override, so a miss is a broken read. */
async function gameOf(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, { where }: GameOverride): Promise<{ match: SportEventRoundMatch; game: SportEventRoundMatchGame }> {
  for (const match of await deps.matches.findBySportEvent(where.sportEventId)) {
    const game = match.games.find((each) => each.id === where.gameId);
    if (game !== undefined) return { match, game };
  }
  throw new SportEventError(`Sport event ${where.sportEventId} has no Game ${where.gameId}.`, 'BRACKET_MATCH_NOT_FOUND', 404);
}

/**
 * Each override with its Game in its event's bracket: the brackets of all their events in one
 * read. An override's Game goes only with the override, so a miss is a broken row, which fails
 * the read rather than answering for every override it reads.
 */
async function gamesOf<Where extends GameWhere>(deps: Pick<AdminOverrideFactAccessDeps, 'matches'>, overrides: readonly Where[]): Promise<{ override: Where; match: SportEventRoundMatch; game: SportEventRoundMatchGame }[]> {
  if (overrides.length === 0) return [];
  const matches = await deps.matches.findBySportEvents([...new Set(overrides.map(({ where }) => where.sportEventId))]);
  const gameById = new Map(matches.flatMap((match) => match.games.map((game) => [game.id, { match, game }] as const)));
  return overrides.map((override) => {
    const found = gameById.get(override.where.gameId);
    if (found === undefined) throw new Error(`Override ${override.id} names Game ${override.where.gameId}, which sport event ${override.where.sportEventId} does not hold.`);
    return { override, ...found };
  });
}

/** An override of a field row's fact. */
/** The facts of a row of an event's field. */
type FieldRowFact = typeof AdminOverrideFact.FIELD_ROW_RANKING | typeof AdminOverrideFact.FIELD_ROW_SEED | typeof AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN | typeof AdminOverrideFact.FIELD_ROW_STATUS;
type FieldRowOverride = AdminOverrideRecord<FieldRowFact>;
type FieldRowWhere = AdminOverrideWhere<FieldRowFact>;

/** The overrides' field rows in one read. An override's row goes only with the override, so a miss is a broken read. */
async function fieldRowsOf(deps: Pick<AdminOverrideFactAccessDeps, 'fieldRows'>, overrides: readonly FieldRowWhere[]): Promise<{ id: string; row: SportEventParticipant }[]> {
  if (overrides.length === 0) return [];
  const rows = new Map((await deps.fieldRows.findByIds(overrides.map(({ where }) => where.sportEventParticipantId))).map((row) => [row.id, row]));
  return overrides.map(({ id, where }) => {
    const row = rows.get(where.sportEventParticipantId);
    if (row === undefined) throw new Error(`Override ${id} names field row ${where.sportEventParticipantId}, which does not exist.`);
    return { id, row };
  });
}

/**
 * A field row's number fact (#3286): read from the row, written through the field's hand write. A
 * fill: its removal clears it, and no event sync is queued for it.
 */
function fieldRowNumberAccess(deps: AdminOverrideFactAccessDeps, column: FieldRowNumberColumn): AdminOverrideFactAccess<number, FieldRowFact> {
  const valueOf = (row: SportEventParticipant): number | null => row[column] ?? null;
  return {
    read: async (override) => {
      const [found] = await fieldRowsOf(deps, [override]);
      // A field value settles nothing: contests settle on results.
      return { value: found === undefined ? null : valueOf(found.row), settledSlot: () => Promise.resolve(null) };
    },
    readValues: async (overrides) => new Map((await fieldRowsOf(deps, overrides)).map(({ id, row }) => [id, valueOf(row)] as const)),
    write: (override: FieldRowOverride, value, source, at) => deps.field.writeNumberValue(override.where.sportEventId, override.where.sportEventParticipantId, column, value, source, at),
    // A fill is never held against the feed, so its removal waits on no sync.
    syncKinds: [],
  };
}

export function createAdminOverrideFactAccesses(deps: AdminOverrideFactAccessDeps): AdminOverrideFactAccesses {
  return {
    [AdminOverrideFact.GAME_KICKOFF]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        // A kickoff settles nothing: contests settle on results.
        return { value: gameKickoffWithPrecisionOf(game, match), settledSlot: () => Promise.resolve(null) };
      },
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, match, game }) => [override.id, gameKickoffWithPrecisionOf(game, match)] as const)),
      write: async (override, kickoff, source, at) => {
        const { match, game } = await gameOf(deps, override);
        await writeAdminGameKickoff(deps, { sportEventId: override.where.sportEventId, match, game }, kickoff, source, at);
      },
      // A kickoff comes with its league's game slate, which no event's Sync now runs; it is fill-only, so no removal waits on the feed.
      syncKinds: [],
    },
    [AdminOverrideFact.GAME_PERIOD_SCORES]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return { value: sidePeriodScoresOf(game, override.where.sideNumber), settledSlot: () => deps.results.sidePeriodScoresSettledSlot(match, game.id) };
      },
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, game }) => [override.id, sidePeriodScoresOf(game, override.where.sideNumber)] as const)),
      write: async ({ where }, periods, source) => {
        // The side's periods of play as a whole; its shoot-out is the final's, and the write keeps it.
        await deps.results.saveSidePeriodScores(where.sportEventId, where.gameId, where.sideNumber, periods ?? [], source);
      },
      syncKinds: [ProviderSyncKind.SCORES],
    },
    [AdminOverrideFact.GAME_SIDE_SCORE]: {
      read: async (override) => {
        const { match, game } = await gameOf(deps, override);
        return { value: sideFinalScoreOf(game, override.where.sideNumber), settledSlot: () => deps.results.sideFinalSettledSlot(match, game.id) };
      },
      readValues: async (overrides) => new Map((await gamesOf(deps, overrides)).map(({ override, game }) => [override.id, sideFinalScoreOf(game, override.where.sideNumber)] as const)),
      write: async ({ where }, final, source) => {
        await deps.results.saveSideFinal(where.sportEventId, where.gameId, where.sideNumber, final, source);
      },
      syncKinds: [ProviderSyncKind.SCORES],
    },
    [AdminOverrideFact.FIELD_ROW_RANKING]: fieldRowNumberAccess(deps, 'ranking'),
    [AdminOverrideFact.FIELD_ROW_SEED]: fieldRowNumberAccess(deps, 'seedNumber'),
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: fieldRowNumberAccess(deps, 'oddsToWin'),
    [AdminOverrideFact.FIELD_ROW_STATUS]: {
      read: async (override) => {
        const [found] = await fieldRowsOf(deps, [override]);
        // A status settles nothing again by itself: a withdrawal rebuilds the boards through its own write.
        return { value: found?.row.status ?? null, settledSlot: () => Promise.resolve(null) };
      },
      readValues: async (overrides) => new Map((await fieldRowsOf(deps, overrides)).map(({ id, row }) => [id, row.status] as const)),
      write: async ({ id, where }, status, source, at) => {
        // A row always has a status: a correction's removal waits on the field sync, and nothing clears it.
        if (status === null) throw new Error(`Admin override ${id} of a field row's status was asked to clear it.`);
        await deps.field.writeStatus(await deps.field.requireEvent(where.sportEventId), where.sportEventParticipantId, status, source, at);
      },
      // A removed correction brings the feed's status back with the event's field sync.
      syncKinds: [ProviderSyncKind.FIELD],
    },
  };
}
