/**
 * The box score writer (#2026): the one writer of a Game's
 * player stat rows (`SportEventRoundMatchGamePlayerStat`). It takes a league's box score lines for
 * some of its Games and keeps each Game's rows to what the feed last sent.
 *
 * Each line is placed on a side of its Game's Match, the same way in every sport:
 * - the player's own side, where the player is a side of the Match (a golfer, a driver);
 * - otherwise, once a player has rows in the Game, the side those rows are on (#2340): a
 *   correction changes only the values, and the side is never recomputed, so a trade after the
 *   Game moves nothing;
 * - otherwise, on the first write, the side of the team the feed's line names, the team the
 *   player played for in that Game, never today's roster.
 * A first line naming no team, or one that is not a side of the Game, is refused, raising one
 * BOX_SCORE_PLAYER_NOT_IN_GAME warning naming the team the line gave where the league maps it
 * (#2388); a feed id no player of the league is mapped from raises
 * UNMAPPED_PARTICIPANT, as the roster sync's does. Only the players whose lines place are
 * rewritten, each to exactly the stats their line sends (#2340): a player whose line is refused, or
 * who has no line this time, keeps their stored rows, as a Game the feed sent no line for keeps
 * its rows. An empty answer is not a correction. So a player line the feed later drops is kept:
 * nothing here deletes a player's rows from a Game.
 *
 * A change to a Game a settled contest picking players covers is still written, the feed being the
 * truth, and raises one STATS_CHANGED_AFTER_SETTLEMENT warning per Game for a root admin to look
 * at: nothing re-scores a settled contest.
 *
 * The Games whose rows changed have their players scored in the same unit of work (#3118), so a
 * Game's points never lag its box score. The first read of a Game begun after it was final (#2670)
 * has its players scored whether or not its rows changed, and the scoring marks the Game as having
 * its final box score (`SportEventRoundMatchGame.finalBoxScoreAt`): a contest picking players
 * settles only once every Game it covers has one. A read that sent no line for the Game is not one.
 *
 * It reads in a fixed few queries however many Games and players there are, and writes only the
 * Games whose rows changed, and their scores, in one unit of work.
 */

import type { GamePlayerStatRepository, GamePlayerStatRow, StatGame, UnitOfWork } from '@poolmaster/shared/db';
import { providerRowOf, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SyncWriteDisposition, SyncWriteSubject, type ProviderCode, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import { summarizeSyncWriteRows, type SyncWriteDetailRow, type SyncWriteDiagnostics } from '../core/sync-write-diagnostics';
import type { ProviderPlayerGameStats } from '../core/provider-interface';
import type { GamePlayerScoreService } from '../../player-scores/game-player-score-service';
import type { ProviderSyncFindingService, UnmappedFeedParticipant } from '../findings/provider-sync-finding-service';

export interface GamePlayerStatWriterOptions {
  stats: GamePlayerStatRepository;
  /** The one writer of players' composite Game scores, which scores the Games a write changed (#2027). */
  scores: Pick<GamePlayerScoreService, 'scoreGames'>;
  /** Holds the stat rows and their scores in one unit of work (#3118). */
  unitOfWork: UnitOfWork;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseOfProvider' | 'raiseUnmappedParticipants' | 'resolveMovedSubjectsOfProvider' | 'resolveOfEventValuesOfProvider'>;
}

/** What one write read and left out; what it wrote is its rows (`GamePlayerStatWrite`). */
export interface GamePlayerStatWriteCounts {
  /** Games the feed sent a line for. */
  gamesRead: number;
  /** Players refused, once per event: they play no side of their Game. */
  playersNotInGame: number;
  /**
   * Of those, the ones whose line names a team the league does not map (#2388): their finding
   * names no team, as one whose line names none does, so the run says which it was.
   */
  playersNotInGameTeamUnmapped: number;
  /** Feed ids no player of the league is mapped from. */
  playersUnmapped: number;
  /** Changed Games a settled contest picking players covers, each raised for a root admin. */
  gamesChangedAfterSettlement: number;
}

/**
 * What one write did (#3283): its counts, and a change row for each Game the feed sent lines for
 * (its stat rows created, rewritten or unchanged) and each player line nothing of ours holds.
 */
export type GamePlayerStatWrite = GamePlayerStatWriteCounts & { writeDiagnostics: SyncWriteDiagnostics };

/**
 * A line whose player is known as one of our participants: the feed's line once its feed id is
 * mapped, or a root admin's line on a test Game (#2031). `teamId` is the team the line
 * names, when it names one the league has; `source` is what the caller reports a refusal by.
 */
export interface ResolvedStatLine<Source> {
  game: StatGame;
  participantId: string;
  teamId: string | undefined;
  stats: ReadonlyArray<{ stat: GamePlayerStatRow['stat']; value: number }>;
  source: Source;
}

/** What writing resolved lines did: the Games rewritten, and the lines no side of their Game takes. */
export interface ResolvedStatWrite<Source> {
  changedGameIds: string[];
  /** The stat rows each changed Game held before the write and holds after it. */
  rowCounts: ReadonlyMap<string, { before: number; after: number }>;
  rowsWritten: number;
  /** Lines whose player is not a side of the Game, has no rows in it, and whose team is not a side either. */
  notInGame: Array<ResolvedStatLine<Source>>;
  /** Changed Games a settled contest picking players covers. */
  changedAfterSettlement: StatGame[];
}

/**
 * One line's stat rows, on the side the player played: their own side; else the side their rows
 * in the Game are already on; else, on a first write, the side of the team the line names. The one
 * rule that places a stat, for every sport. Undefined when no side takes it.
 */
function placeStatLine(
  line: ResolvedStatLine<unknown>,
  /** The side the player's stored rows in this Game are on, if they have any. */
  keptSideId: string | undefined,
): GamePlayerStatRow[] | undefined {
  const { game, participantId, teamId } = line;
  const sideId = game.sides.find((each) => each.participantId === participantId)?.sportEventRoundMatchSideId
    ?? keptSideId
    ?? (teamId === undefined ? undefined : game.sides.find((each) => each.participantId === teamId)?.sportEventRoundMatchSideId);
  if (sideId === undefined) return undefined;
  // A line naming one stat twice is taken at its last word.
  const values = new Map(line.stats.map((each) => [each.stat, each.value]));
  return [...values].map(([stat, value]) => ({
    sportEventRoundMatchId: game.sportEventRoundMatchId,
    sportEventRoundMatchGameId: game.sportEventRoundMatchGameId,
    sportEventRoundMatchSideId: sideId,
    participantId,
    stat,
    value,
  }));
}

function rowKey(row: GamePlayerStatRow): string {
  return [row.sportEventRoundMatchGameId, row.participantId, row.stat].join('|');
}

function playerKey(gameId: string, participantId: string): string {
  return [gameId, participantId].join('|');
}

/** Whether a Game's rows hold the same values: a kept row's side is never recomputed, so it is not compared. */
function sameRows(left: readonly GamePlayerStatRow[], right: readonly GamePlayerStatRow[]): boolean {
  if (left.length !== right.length) return false;
  const byKey = new Map(left.map((row) => [rowKey(row), row]));
  return right.every((row) => byKey.get(rowKey(row))?.value === row.value);
}

export class GamePlayerStatWriter {
  constructor(private readonly options: GamePlayerStatWriterOptions) {}

  /**
   * Writes the feed's lines onto the Games they name. A line naming a game not among `games` is no
   * line of this write and is ignored.
   */
  async write(input: {
    sportLeagueId: string;
    providerCode: ProviderCode;
    /** The Provider row the sync read, as its findings are raised against it. */
    providerRowId: string;
    games: readonly StatGame[];
    lines: readonly ProviderPlayerGameStats[];
    /** When the read began: a Game final before it, read for the first time since, gets its final box score (#2670). */
    readStartedAt: Date;
  }): Promise<GamePlayerStatWrite> {
    const gameByProviderId = new Map(input.games.flatMap((game) => (game.providerGameId === null ? [] : [[game.providerGameId, game] as const])));
    const lines = input.lines.filter((line) => gameByProviderId.has(line.providerGameId));
    const sentFor = new Set(lines.map((line) => line.providerGameId));
    const finalReadGameIds = input.games
      .filter((game) => !game.finalBoxScoreRead && game.completedAt !== null && game.completedAt < input.readStartedAt
        && game.providerGameId !== null && sentFor.has(game.providerGameId))
      .map((game) => game.sportEventRoundMatchGameId);

    // The players and teams the lines name: two reads, however many.
    const [players, teams] = await Promise.all([
      this.options.stats.findStatPlayers({ sportLeagueId: input.sportLeagueId, providerCode: input.providerCode, playerExternalIds: lines.map((line) => line.playerExternalId) }),
      this.options.stats.findStatTeams({ sportLeagueId: input.sportLeagueId, providerCode: input.providerCode, teamExternalIds: lines.flatMap((line) => (line.teamExternalId === null ? [] : [line.teamExternalId])) }),
    ]);
    const unmapped = new Map<string, UnmappedFeedParticipant>();
    const resolved: Array<ResolvedStatLine<ProviderPlayerGameStats>> = [];
    for (const line of lines) {
      const game = gameByProviderId.get(line.providerGameId);
      if (game === undefined) continue;
      const player = players.get(line.playerExternalId);
      if (player === undefined) {
        unmapped.set(line.playerExternalId, { externalId: line.playerExternalId, name: line.playerName });
        continue;
      }
      const teamId = line.teamExternalId === null ? undefined : teams.get(line.teamExternalId);
      resolved.push({ game, participantId: player.participantId, teamId, stats: line.stats, source: line });
    }
    const written = await this.writeResolved(input.sportLeagueId, input.games, resolved, finalReadGameIds);

    const notInGame = new Map<string, Omit<ProviderSyncFindingRaise, 'providerId'>>();
    const notInGameTeamUnmapped = new Set<string>();
    for (const { game, teamId, source: line } of written.notInGame) {
      const key = `${game.sportEventId}|${line.playerExternalId}`;
      notInGame.set(key, notInGameFinding(input.sportLeagueId, game, line, teamId ?? null));
      if (line.teamExternalId !== null && teamId === undefined) notInGameTeamUnmapped.add(key);
      else notInGameTeamUnmapped.delete(key);
    }

    await this.options.findings.raiseUnmappedParticipants({ sportLeagueId: input.sportLeagueId, provider: providerRowOf(input), participants: [...unmapped.values()] });
    const changedAfterSettlement = written.changedAfterSettlement.map((game) => statsChangedAfterSettlementFinding(input.sportLeagueId, game));
    // A player's finding names the team their line gave, so a line whose team changed since the
    // last sync (most often a team mapped since) closes the finding naming the old one, rather
    // than leaving two open for one player and event (#2388).
    await this.options.findings.resolveMovedSubjectsOfProvider(providerRowOf(input), {
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
      sportLeagueId: input.sportLeagueId,
      subjects: [...notInGame.values()].flatMap((finding) => (finding.sportEventId == null || finding.providerValue == null ? [] : [{
        sportEventId: finding.sportEventId,
        providerValue: finding.providerValue,
        participantId: finding.participantId ?? null,
      }])),
    });
    await this.options.findings.raiseOfProvider(providerRowOf(input), [...notInGame.values(), ...changedAfterSettlement]);
    // A player whose line placed this time is in the Game now (a team mapped since, say): their
    // open finding that they were not closes (#2621), one call per event.
    const placedByEvent = new Map<string, Set<string>>();
    for (const { game, source: line } of resolved) {
      if (notInGame.has(`${game.sportEventId}|${line.playerExternalId}`)) continue;
      const placed = placedByEvent.get(game.sportEventId) ?? new Set<string>();
      placed.add(line.playerExternalId);
      placedByEvent.set(game.sportEventId, placed);
    }
    for (const [sportEventId, placed] of placedByEvent) {
      await this.options.findings.resolveOfEventValuesOfProvider(providerRowOf(input), {
        kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
        sportLeagueId: input.sportLeagueId,
        sportEventId,
        providerValues: [...placed],
      });
    }
    return {
      gamesRead: sentFor.size,
      writeDiagnostics: summarizeSyncWriteRows([
        ...input.games.flatMap((game) => (game.providerGameId !== null && sentFor.has(game.providerGameId) ? [gameStatRow(input.providerCode, game, written.rowCounts.get(game.sportEventRoundMatchGameId))] : [])),
        ...[...unmapped.values()].map((player): SyncWriteDetailRow => ({
          id: `box-score-player:${player.externalId}`,
          entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT,
          disposition: SyncWriteDisposition.NOT_MATCHED,
          providerCode: input.providerCode,
          participantExternalId: player.externalId,
          ...(player.name !== null && { name: player.name }),
        })),
      ]),
      playersNotInGame: notInGame.size,
      playersNotInGameTeamUnmapped: notInGameTeamUnmapped.size,
      playersUnmapped: unmapped.size,
      gamesChangedAfterSettlement: changedAfterSettlement.length,
    };
  }

  /**
   * Writes a root admin's lines onto one Game of a test event (#2031): the same placement, the
   * same rewrite and the same follow-ups as the feed's lines. A change to a Game a settled contest
   * picking players covers raises the same STATS_CHANGED_AFTER_SETTLEMENT warning, naming no
   * provider. The caller checks first that every line's team is a side of the Game.
   */
  async writeTestGame<Source>(input: { sportLeagueId: string; game: StatGame; lines: ReadonlyArray<ResolvedStatLine<Source>> }): Promise<ResolvedStatWrite<Source>> {
    const written = await this.writeResolved(input.sportLeagueId, [input.game], input.lines, []);
    if (written.changedAfterSettlement.length > 0) {
      await this.options.findings.raise(written.changedAfterSettlement.map((game) => ({ ...statsChangedAfterSettlementFinding(input.sportLeagueId, game), providerId: null })));
    }
    return written;
  }

  /**
   * The one write of resolved lines: each placed on its side, only the players whose lines place
   * rewritten, and only the Games whose rows changed written and scored, in one unit of work (#3118).
   * Reads the Games' stored rows once. The Games of a final read (#2670) are scored with them,
   * changed or not, in the same scoring.
   */
  private async writeResolved<Source>(
    sportLeagueId: string,
    games: readonly StatGame[],
    lines: ReadonlyArray<ResolvedStatLine<Source>>,
    finalReadGameIds: readonly string[],
  ): Promise<ResolvedStatWrite<Source>> {
    const kept = await this.options.stats.findGameStats([...new Set(lines.map((line) => line.game.sportEventRoundMatchGameId))]);
    const keptSideByPlayer = new Map(kept.map((row) => [playerKey(row.sportEventRoundMatchGameId, row.participantId), row.sportEventRoundMatchSideId]));

    const rowsByGame = new Map<string, Map<string, GamePlayerStatRow>>();
    const placedByGame = new Map<string, Set<string>>();
    const notInGame: Array<ResolvedStatLine<Source>> = [];
    for (const line of lines) {
      const gameId = line.game.sportEventRoundMatchGameId;
      const placed = placeStatLine(line, keptSideByPlayer.get(playerKey(gameId, line.participantId)));
      if (placed === undefined) {
        notInGame.push(line);
        continue;
      }
      const rows = rowsByGame.get(gameId) ?? new Map<string, GamePlayerStatRow>();
      for (const row of placed) rows.set(rowKey(row), row);
      rowsByGame.set(gameId, rows);
      placedByGame.set(gameId, new Set([...(placedByGame.get(gameId) ?? []), line.participantId]));
    }
    // Only players whose lines place are rewritten (#2340): a player whose line is refused, or who
    // has no line this time, keeps their stored rows in a Game rewritten for the others.
    for (const row of kept) {
      const rows = rowsByGame.get(row.sportEventRoundMatchGameId);
      if (rows === undefined || placedByGame.get(row.sportEventRoundMatchGameId)?.has(row.participantId) === true) continue;
      rows.set(rowKey(row), row);
    }

    const changed = [...rowsByGame.keys()].filter((gameId) => !sameRows(
      kept.filter((row) => row.sportEventRoundMatchGameId === gameId),
      [...(rowsByGame.get(gameId)?.values() ?? [])],
    ));
    const rows = changed.flatMap((gameId) => [...(rowsByGame.get(gameId)?.values() ?? [])]);
    const finalRead = new Set(finalReadGameIds);
    const changedIds = new Set(changed);
    const scored = games.filter((game) => changedIds.has(game.sportEventRoundMatchGameId) || finalRead.has(game.sportEventRoundMatchGameId));
    await this.options.unitOfWork.run(async () => {
      await this.options.stats.replaceGameStats({ sportLeagueId, sportEventRoundMatchGameIds: changed, rows });
      if (scored.length === 0) return;
      await this.options.scores.scoreGames({
        sportLeagueId,
        sportEventRoundMatchGameIds: scored.map((game) => game.sportEventRoundMatchGameId),
        finalBoxScoreGameIds: scored.filter((game) => finalRead.has(game.sportEventRoundMatchGameId)).map((game) => game.sportEventRoundMatchGameId),
      });
    });
    return {
      changedGameIds: changed,
      rowCounts: new Map(changed.map((gameId) => [gameId, {
        before: kept.filter((row) => row.sportEventRoundMatchGameId === gameId).length,
        after: rowsByGame.get(gameId)?.size ?? 0,
      }])),
      rowsWritten: rows.length,
      notInGame,
      changedAfterSettlement: games.filter((game) => game.coveredBySettledPlayerPickContest && changedIds.has(game.sportEventRoundMatchGameId)),
    };
  }
}

/**
 * A Game's change row: its stat rows created where it held none, rewritten where it held some, or
 * unchanged where the feed's lines were what it held (`rowCounts` has no entry).
 */
function gameStatRow(providerCode: ProviderCode, game: StatGame, counts: { before: number; after: number } | undefined): SyncWriteDetailRow {
  const row = {
    id: `game-player-stats:${game.sportEventRoundMatchGameId}`,
    entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT,
    providerCode,
    ...(game.providerGameId !== null && { externalId: game.providerGameId }),
    internalId: game.sportEventRoundMatchGameId,
  };
  if (counts === undefined) return { ...row, disposition: SyncWriteDisposition.UNCHANGED };
  return {
    ...row,
    disposition: counts.before === 0 ? SyncWriteDisposition.CREATED : SyncWriteDisposition.UPDATED,
    ...(counts.before > 0 && { before: { statRows: counts.before } }),
    after: { statRows: counts.after },
  };
}

/** The finding for a refused line: the player as the feed named them, and the team the line gave where the league maps it (#2388). */
function notInGameFinding(sportLeagueId: string, game: StatGame, line: ProviderPlayerGameStats, lineTeamParticipantId: string | null): Omit<ProviderSyncFindingRaise, 'providerId'> {
  return {
    kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
    severity: ProviderSyncFindingSeverity.WARNING,
    sportLeagueId,
    sportEventId: game.sportEventId,
    providerValue: line.playerExternalId,
    providerValueName: line.playerName,
    participantId: lineTeamParticipantId,
  };
}

function statsChangedAfterSettlementFinding(sportLeagueId: string, game: StatGame): Omit<ProviderSyncFindingRaise, 'providerId'> {
  return {
    kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
    severity: ProviderSyncFindingSeverity.WARNING,
    sportLeagueId,
    sportEventId: game.sportEventId,
    seasonSlotId: game.seasonSlotId,
    providerValue: game.providerGameId,
    providerValueName: null,
  };
}
