/**
 * The BALLDONTLIE box score read (#2026): one league's players' stats in the games asked for, from
 * its per-game player stats endpoint (`box-score-contract.ts`), each row a player's line in one
 * game with the stats the vendor sent. A Game's box score is its whole list of lines, so one line
 * that cannot be read sets the Game aside (#4494): the rest of its lines would be read as all of
 * it. A row naming no game fails the read, since whose box score is short of it is not known.
 */

import { SyncWriteSubject } from '@poolmaster/shared/domain';
import type { ProviderPlayerGameStats } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import { BALLDONTLIE_MAX_PER_PAGE, BalldontlieContractError, type BalldontlieClient } from './balldontlie-client';
import type { BoxScoreEndpoint } from './box-score-contract';
import { participantFeedId } from './participant-feed-id';
import { fieldsOf, readEachRow, unreadRow } from './vendor-row';

/**
 * A vendor game id: a positive whole number. Anything else names no game of the vendor's. It only
 * refuses an id; nothing is read from what an id says.
 */
const GAME_ID_PATTERN = /^[1-9]\d{0,9}$/;

export class BoxScoreReader {
  constructor(
    private readonly client: BalldontlieClient,
    private readonly endpoint: BoxScoreEndpoint,
  ) {}

  /**
   * Every player's line in the games, read a page of games at a time, and beside them each Game set
   * aside because a line of it could not be read. An id that is no vendor game id is refused before
   * anything is read, as the vendor would refuse it.
   */
  async boxScores(providerGameIds: readonly string[]): Promise<FeedRows<ProviderPlayerGameStats>> {
    const malformed = providerGameIds.filter((id) => !GAME_ID_PATTERN.test(id));
    if (malformed.length > 0) throw new BalldontlieContractError(this.endpoint.path, malformed.map((id) => `"${id}" is not a game id`));
    const lines: ProviderPlayerGameStats[] = [];
    const issuesByGame = new Map<string, string[]>();
    const ids = [...new Set(providerGameIds)].map(Number);
    for (let start = 0; start < ids.length; start += BALLDONTLIE_MAX_PER_PAGE) {
      const read = readEachRow(
        await this.client.getAllRows<Record<string, unknown>>(this.endpoint.path, { [this.endpoint.gameIdsParam]: ids.slice(start, start + BALLDONTLIE_MAX_PER_PAGE) }, this.endpoint.rowSchema),
        (row) => this.toLine(row),
      );
      lines.push(...read.rows);
      for (const { raw, issues } of read.unread) {
        const { gameId, playerId } = this.endpoint.ids(fieldsOf(raw));
        if (!Number.isInteger(gameId)) throw new BalldontlieContractError(this.endpoint.path, ['a box score row names no game', ...issues]);
        const line = issues.map((issue) => `player ${String(playerId ?? 'not named')}: ${issue}`);
        issuesByGame.set(String(gameId), [...(issuesByGame.get(String(gameId)) ?? []), ...line]);
      }
    }
    return {
      rows: lines.filter((line) => !issuesByGame.has(line.providerGameId)),
      failedRows: [...issuesByGame].map(([externalId, issues]) => ({ ...unreadRow(SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, issues), externalId })),
    };
  }

  private toLine(row: Record<string, unknown>): ProviderPlayerGameStats {
    const { gameId, playerId, playerName, teamId } = this.endpoint.ids(row);
    if (gameId === undefined || playerId === undefined) {
      throw new BalldontlieContractError(this.endpoint.path, [`a box score row names no ${gameId === undefined ? 'game' : 'player'}`]);
    }
    const stats = Object.entries(this.endpoint.columns).flatMap(([column, stat]) => {
      const value = row[column];
      return typeof value === 'number' ? [{ stat, value }] : [];
    });
    return { providerGameId: String(gameId), playerExternalId: participantFeedId(playerId), playerName, teamExternalId: teamId === undefined ? null : participantFeedId(teamId), stats };
  }
}
