/**
 * A vendor's rows read one by one (#4494): each through its reader's mapping, and one that cannot be
 * read as the FAILED row its sync run keeps, named as far as the vendor's row names itself.
 */

import { z } from 'zod';
import { ProviderCode, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import type { UnreadGame } from '../../core/short-game-list';
import type { ProviderParticipant } from '../../core/provider-interface';
import type { FailedSyncRow, FeedRows } from '../../core/sync-write-diagnostics';
import { BalldontlieContractError, type UnreadVendorRow, type VendorRows } from './balldontlie-client';
import { participantFeedId } from './participant-feed-id';

/**
 * Each row through `toRead`: a row its mapping refuses as breaking the vendor's contract is unread
 * too, beside the rows its schema refused. Any other error is ours, and ends the read.
 */
export function readEachRow<Row, Read>({ rows, unread }: VendorRows<Row>, toRead: (row: Row) => Read): VendorRows<Read> {
  const read: VendorRows<Read> = { rows: [], unread: [...unread] };
  for (const row of rows) {
    try {
      read.rows.push(toRead(row));
    } catch (error) {
      if (!(error instanceof BalldontlieContractError)) throw error;
      read.unread.push({ raw: row, issues: error.issues });
    }
  }
  return read;
}

/** The name parts a vendor player may carry, in any league's shape; a part that does not read is left out. */
const namePart = z.string().min(1).optional().catch(undefined);
const vendorPlayerSchema = z.object({
  id: z.number().int().optional().catch(undefined),
  display_name: namePart,
  name: namePart,
  first_name: namePart,
  last_name: namePart,
});

/**
 * The FAILED row of a vendor row about a player: `playerOf` says where the row nests them, and their
 * id and name are on it where that much could be read.
 */
export function failedPlayerRow(
  entityType: FailedSyncRow['entityType'],
  { raw, issues }: UnreadVendorRow,
  playerOf: (raw: Readonly<Record<string, unknown>>) => unknown,
): FailedSyncRow {
  const player = vendorPlayerSchema.safeParse(playerOf(fieldsOf(raw))).data;
  const name = player?.display_name ?? player?.name ?? [player?.first_name, player?.last_name].filter((part) => part !== undefined).join(' ');
  return {
    ...unreadRow(entityType, issues),
    ...(player?.id !== undefined && { externalId: participantFeedId(player.id) }),
    ...(name !== '' && { name }),
  };
}

/**
 * The rows a reader's list mappings can use (#4602): each tried on its own, so a row one of them
 * refuses as breaking the vendor's contract is unread and the rest are mapped as a list.
 */
export function usableRows<Row>(rows: VendorRows<Row>, mapAlone: (row: Row) => unknown): VendorRows<Row> {
  return readEachRow(rows, (row) => {
    mapAlone(row);
    return row;
  });
}

/**
 * A list with at least one row that reads, or none at all: one of which no row reads is a failed
 * read (#4494), since it says nothing of the vendor's rows.
 */
export function partlyRead<Row>(list: VendorRows<Row>, path: string): VendorRows<Row> {
  if (list.rows.length === 0) everyRow(list, path);
  return list;
}

/** A league's teams, drivers or golfers from its list, each read on its own (#4602): one that could not be is a FAILED row beside them. */
export function participantRows<Row>(list: VendorRows<Row>, path: string, toParticipant: (row: Row) => ProviderParticipant): FeedRows<ProviderParticipant> {
  const { rows, unread } = partlyRead(readEachRow(list, toParticipant), path);
  return { rows, failedRows: unread.map((row) => failedPlayerRow(SyncWriteSubject.SPORT_LEAGUE_PARTICIPANT, row, (raw) => raw)) };
}

/** Every row of a list that says nothing when one is missing (#4602): one that did not read fails the read. */
export function everyRow<Row>({ rows, unread }: VendorRows<Row>, path: string): Row[] {
  if (unread.length > 0) throw new BalldontlieContractError(path, unread.flatMap(({ issues }) => issues));
  return rows;
}

const vendorId = z.number().int().optional().catch(undefined);
const vendorTeam = z.object({ id: vendorId }).optional().catch(undefined);
/** A game's id and teams, in any league's shape; a part that does not read is left out. */
const vendorGameSchema = z.object({
  id: vendorId, game_id: vendorId,
  home_team: vendorTeam, visitor_team: vendorTeam, away_team: vendorTeam,
  home_team_id: vendorId, away_team_id: vendorId,
});

/**
 * A vendor game that could not be read, with the id and teams that much of it gives. `idField` is
 * the field its list names a game by: a bracket's rows name theirs `game_id`.
 */
export function unreadGame({ raw, issues }: UnreadVendorRow, idField: 'id' | 'game_id' = 'id'): UnreadGame {
  const game = vendorGameSchema.safeParse(fieldsOf(raw)).data;
  const id = game?.[idField];
  const home = game?.home_team?.id ?? game?.home_team_id;
  const away = game?.visitor_team?.id ?? game?.away_team?.id ?? game?.away_team_id;
  return {
    failedRow: { ...unreadRow(SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, issues), ...(id !== undefined && { externalId: String(id) }) },
    teams: home === undefined || away === undefined ? null : { homeExternalId: participantFeedId(home), awayExternalId: participantFeedId(away) },
  };
}

/** The FAILED row of a vendor row that could not be read, naming nothing yet. */
export function unreadRow(entityType: FailedSyncRow['entityType'], issues: readonly string[]): FailedSyncRow {
  return { entityType, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: issues.join('; '), providerCode: ProviderCode.BALLDONTLIE };
}

/** A raw row's fields by name; none when it is no object. */
export function fieldsOf(raw: unknown): Readonly<Record<string, unknown>> {
  return z.record(z.string(), z.unknown()).safeParse(raw).data ?? {};
}
