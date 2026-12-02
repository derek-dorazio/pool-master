/**
 * The box score writer (#2026, plans/league-model-redesign.md §5): the one writer of a Game's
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
 * It reads in a fixed few queries however many Games and players there are, and writes only the
 * Games whose rows changed, in one transaction.
 */

import type { GamePlayerStatRepository, GamePlayerStatRow, StatGame, StatPlayer } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, type ProviderCode, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import type { ProviderPlayerGameStats } from '../core/provider-interface';
import { DomainEventType } from '../../domain-events/domain-event';
import type { DomainEvents } from '../../domain-events/domain-events';
import type { ProviderSyncFindingService, UnmappedFeedParticipant } from '../findings/provider-sync-finding-service';

export interface GamePlayerStatWriterOptions {
  stats: GamePlayerStatRepository;
  /** Collects the jobs that follow a box score change (#2027: its players are scored again). */
  domainEvents: Pick<DomainEvents, 'collect'>;
  findings: Pick<ProviderSyncFindingService, 'raiseOfSource' | 'raiseUnmappedParticipants' | 'resolveMovedSubjectsOfSource'>;
}

/** What one write did. */
export interface GamePlayerStatWriteCounts {
  /** Games the feed sent a line for. */
  gamesRead: number;
  /** Games whose rows were rewritten, since what the feed sent differs from what was kept. */
  gamesChanged: number;
  /** Stat rows the changed Games now hold. */
  rowsWritten: number;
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

/** A line placed on its Game's side, or why it was not. */
type PlacedStatLine =
  | { placed: true; participantId: string; rows: GamePlayerStatRow[] }
  | { placed: false; reason: typeof StatLineRefusal[keyof typeof StatLineRefusal] };

/** Why a line is not written. */
const StatLineRefusal = {
  /** No player of the league is mapped from the line's feed id. */
  UNMAPPED: 'UNMAPPED',
  /** The player is not a side of the Game, has no rows in it yet, and their line names no team that is. */
  NOT_IN_GAME: 'NOT_IN_GAME',
} as const;

/**
 * One line's stat rows, on the side the player played: their own side; else the side their rows
 * in the Game are already on; else, on a first write, the side of the team the line names. The one
 * rule that places a stat, for every sport.
 */
function placeStatLine(
  game: StatGame,
  player: StatPlayer | undefined,
  line: ProviderPlayerGameStats,
  /** The side the player's stored rows in this Game are on, if they have any. */
  keptSideId: string | undefined,
  /** The participant of the team the line names, if the feed names one mapped in the league. */
  lineTeamParticipantId: string | undefined,
): PlacedStatLine {
  if (player === undefined) return { placed: false, reason: StatLineRefusal.UNMAPPED };
  const sideId = game.sides.find((each) => each.participantId === player.participantId)?.sportEventRoundMatchSideId
    ?? keptSideId
    ?? (lineTeamParticipantId === undefined ? undefined : game.sides.find((each) => each.participantId === lineTeamParticipantId)?.sportEventRoundMatchSideId);
  if (sideId === undefined) return { placed: false, reason: StatLineRefusal.NOT_IN_GAME };
  // A feed naming one stat twice in a line is taken at its last word.
  const values = new Map(line.stats.map((each) => [each.stat, each.value]));
  return {
    placed: true,
    participantId: player.participantId,
    rows: [...values].map(([stat, value]) => ({
      sportEventRoundMatchId: game.sportEventRoundMatchId,
      sportEventRoundMatchGameId: game.sportEventRoundMatchGameId,
      sportEventRoundMatchSideId: sideId,
      participantId: player.participantId,
      stat,
      value,
    })),
  };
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
   * Writes the lines onto the Games they name. A line naming a game not among `games` is no line
   * of this write and is ignored.
   */
  async write(input: {
    sportLeagueId: string;
    providerCode: ProviderCode;
    /** The feed's provider id, as its findings are raised against it. */
    providerSourceId: string;
    games: readonly StatGame[];
    lines: readonly ProviderPlayerGameStats[];
  }): Promise<GamePlayerStatWriteCounts> {
    const gameByProviderId = new Map(input.games.flatMap((game) => (game.providerGameId === null ? [] : [[game.providerGameId, game] as const])));
    const lines = input.lines.filter((line) => gameByProviderId.has(line.providerGameId));

    // The players and teams the lines name, and the Games' stored rows: three reads, however many.
    const [players, teams, kept] = await Promise.all([
      this.options.stats.findStatPlayers({ sportLeagueId: input.sportLeagueId, providerCode: input.providerCode, playerExternalIds: lines.map((line) => line.playerExternalId) }),
      this.options.stats.findStatTeams({ sportLeagueId: input.sportLeagueId, providerCode: input.providerCode, teamExternalIds: lines.flatMap((line) => (line.teamExternalId === null ? [] : [line.teamExternalId])) }),
      this.options.stats.findGameStats([...new Set(lines.flatMap((line) => {
        const game = gameByProviderId.get(line.providerGameId);
        return game === undefined ? [] : [game.sportEventRoundMatchGameId];
      }))]),
    ]);
    const keptSideByPlayer = new Map(kept.map((row) => [playerKey(row.sportEventRoundMatchGameId, row.participantId), row.sportEventRoundMatchSideId]));

    const rowsByGame = new Map<string, Map<string, GamePlayerStatRow>>();
    const placedByGame = new Map<string, Set<string>>();
    const unmapped = new Map<string, UnmappedFeedParticipant>();
    const notInGame = new Map<string, Omit<ProviderSyncFindingRaise, 'providerId'>>();
    const notInGameTeamUnmapped = new Set<string>();
    for (const line of lines) {
      const game = gameByProviderId.get(line.providerGameId);
      if (game === undefined) continue;
      const player = players.get(line.playerExternalId);
      const keptSideId = player === undefined ? undefined : keptSideByPlayer.get(playerKey(game.sportEventRoundMatchGameId, player.participantId));
      const lineTeamParticipantId = line.teamExternalId === null ? undefined : teams.get(line.teamExternalId);
      const placed = placeStatLine(game, player, line, keptSideId, lineTeamParticipantId);
      if (!placed.placed) {
        if (placed.reason === StatLineRefusal.UNMAPPED) unmapped.set(line.playerExternalId, { externalId: line.playerExternalId, name: line.playerName });
        else {
          const key = `${game.sportEventId}|${line.playerExternalId}`;
          notInGame.set(key, notInGameFinding(input.sportLeagueId, game, line, lineTeamParticipantId ?? null));
          if (line.teamExternalId !== null && lineTeamParticipantId === undefined) notInGameTeamUnmapped.add(key);
          else notInGameTeamUnmapped.delete(key);
        }
        continue;
      }
      const rows = rowsByGame.get(game.sportEventRoundMatchGameId) ?? new Map<string, GamePlayerStatRow>();
      for (const row of placed.rows) rows.set(rowKey(row), row);
      rowsByGame.set(game.sportEventRoundMatchGameId, rows);
      placedByGame.set(game.sportEventRoundMatchGameId, new Set([...(placedByGame.get(game.sportEventRoundMatchGameId) ?? []), placed.participantId]));
    }
    // Only players whose lines place are rewritten (#2340): a player whose line is refused, or who
    // has no line this time, keeps their stored rows in a Game rewritten for the others.
    for (const row of kept) {
      const rows = rowsByGame.get(row.sportEventRoundMatchGameId);
      if (rows === undefined || placedByGame.get(row.sportEventRoundMatchGameId)?.has(row.participantId) === true) continue;
      rows.set(rowKey(row), row);
    }

    const readGameIds = [...rowsByGame.keys()];
    const changed = readGameIds.filter((gameId) => !sameRows(
      kept.filter((row) => row.sportEventRoundMatchGameId === gameId),
      [...(rowsByGame.get(gameId)?.values() ?? [])],
    ));
    const rows = changed.flatMap((gameId) => [...(rowsByGame.get(gameId)?.values() ?? [])]);
    const gameIdsByEvent = new Map<string, string[]>();
    for (const game of input.games) {
      if (!changed.includes(game.sportEventRoundMatchGameId)) continue;
      gameIdsByEvent.set(game.sportEventId, [...(gameIdsByEvent.get(game.sportEventId) ?? []), game.sportEventRoundMatchGameId]);
    }
    const followUps = changed.length === 0 ? null : await this.options.domainEvents.collect({
      type: DomainEventType.GAME_PLAYER_STATS_CHANGED,
      sportLeagueId: input.sportLeagueId,
      events: [...gameIdsByEvent].map(([sportEventId, sportEventRoundMatchGameIds]) => ({ sportEventId, sportEventRoundMatchGameIds })),
    });
    await this.options.stats.replaceGameStats({ sportLeagueId: input.sportLeagueId, sportEventRoundMatchGameIds: changed, rows, jobs: followUps?.jobs ?? [] });
    followUps?.queued();

    await this.options.findings.raiseUnmappedParticipants({ sportLeagueId: input.sportLeagueId, providerSourceId: input.providerSourceId, participants: [...unmapped.values()] });
    const changedAfterSettlement = input.games
      .filter((game) => game.coveredBySettledPlayerPickContest && changed.includes(game.sportEventRoundMatchGameId))
      .map((game) => statsChangedAfterSettlementFinding(input.sportLeagueId, game));
    // A player's finding names the team their line gave, so a line whose team changed since the
    // last sync (most often a team mapped since) closes the finding naming the old one, rather
    // than leaving two open for one player and event (#2388).
    await this.options.findings.resolveMovedSubjectsOfSource(input.providerSourceId, {
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
      sportLeagueId: input.sportLeagueId,
      subjects: [...notInGame.values()].flatMap((finding) => (finding.sportEventId == null || finding.providerValue == null ? [] : [{
        sportEventId: finding.sportEventId,
        providerValue: finding.providerValue,
        participantId: finding.participantId ?? null,
      }])),
    });
    await this.options.findings.raiseOfSource(input.providerSourceId, [...notInGame.values(), ...changedAfterSettlement]);
    return {
      gamesRead: new Set(lines.map((line) => line.providerGameId)).size,
      gamesChanged: changed.length,
      rowsWritten: rows.length,
      playersNotInGame: notInGame.size,
      playersNotInGameTeamUnmapped: notInGameTeamUnmapped.size,
      playersUnmapped: unmapped.size,
      gamesChangedAfterSettlement: changedAfterSettlement.length,
    };
  }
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
