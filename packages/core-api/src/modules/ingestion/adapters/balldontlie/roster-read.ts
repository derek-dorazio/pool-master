/**
 * The one roster read every league's reader uses (#2025, #2777): a league's active players, every
 * page of its players endpoint, each mapped to a roster row the same way. A league's contract says
 * only which of its vendor fields hold the player's position code and team (the vendor's spelling
 * for that endpoint); which codes count and what they mean are the league's position mappings
 * (`SportLeaguePositionProviderMapping`), which the roster sync reads.
 */

import type { z } from 'zod';
import { SyncWriteSubject } from '@poolmaster/shared/domain';
import type { ProviderRosterPlayer } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import { BalldontlieContractError, type BalldontlieClient, type BalldontlieQuery, type VendorRows } from './balldontlie-client';
import { participantFeedId } from './participant-feed-id';
import { failedPlayerRow, readEachRow } from './vendor-row';

/** A vendor player as every league's endpoint states it, in the vendor's own field for each fact. */
export interface VendorRosterRow {
  id: number | undefined;
  firstName: string | undefined;
  lastName: string | undefined;
  /** The vendor field the league's endpoint gives a position code in. */
  positionCode: string | undefined;
  team: { id: number | undefined; name: string | undefined } | undefined;
  /** True when the endpoint lists the player on several teams and states none as theirs now; `team` is then undefined. */
  teamsUnstated?: true;
}

/**
 * A vendor player as a roster row: an id and a name are required (a row missing either cannot be read,
 * #4494); a missing team or position code is null, and so is the team
 * of a player listed on several with none stated.
 */
function toProviderRosterPlayer(row: VendorRosterRow, path: string): ProviderRosterPlayer {
  const name = [row.firstName, row.lastName].filter((part) => part !== undefined && part !== '').join(' ');
  if (row.id === undefined || name === '') {
    throw new BalldontlieContractError(path, [`a player has no ${row.id === undefined ? 'id' : 'name'}`]);
  }
  return {
    externalId: participantFeedId(row.id),
    name,
    teamExternalId: row.team?.id === undefined ? null : participantFeedId(row.team.id),
    teamName: row.team?.name ?? null,
    positionCode: row.positionCode === undefined || row.positionCode === '' ? null : row.positionCode,
    ...(row.teamsUnstated === true && { teamsUnstated: true }),
  };
}

/** A league's players endpoint's list, by the schema of one of its rows. */
interface PlayerListSchema<Player> {
  readonly shape: { readonly data: { readonly element: z.ZodType<Player> } };
}

/** Each player read on their own: those a roster holds, and a FAILED row for each that could not be read. */
function toRoster<Player>(players: VendorRows<Player>, path: string, toRow: (player: Player) => VendorRosterRow | null): FeedRows<ProviderRosterPlayer> {
  const read = readEachRow(players, (player) => {
    const row = toRow(player);
    return row === null ? null : toProviderRosterPlayer(row, path);
  });
  return {
    rows: read.rows.filter((player) => player !== null),
    // A players endpoint's row is the player; a roster endpoint's nests them.
    failedRows: read.unread.map((unread) => failedPlayerRow(SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM_ROSTER_PLAYER, unread, ({ player, ...row }) => player ?? row)),
  };
}

/**
 * A league's roster: every page of its players endpoint (`path`, asked with `query`), each player
 * through `toRow` and the one shared mapping, and each that could not be read beside them (#4494).
 * An active players endpoint takes no season: it lists the vendor's current players, so it answers
 * for the league's current Season, the only one the roster sync reads.
 */
export async function readRoster<Player>(
  client: BalldontlieClient,
  path: string,
  query: BalldontlieQuery,
  schema: PlayerListSchema<Player>,
  toRow: (player: Player) => VendorRosterRow,
): Promise<FeedRows<ProviderRosterPlayer>> {
  return toRoster(await client.getAllRows(path, query, schema.shape.data.element), path, toRow);
}

/**
 * A league's roster read one team at a time (#3878), for a feed whose roster endpoint answers per
 * team and season with no pages (the soccer leagues read by matchweek): each team's players, each
 * through the same shared mapping. The teams are the league's own list, asked for first; the
 * season is the one the roster sync asks for, never worked out here.
 */
export async function readTeamRosters<Player>(
  client: BalldontlieClient,
  path: string,
  teamIds: readonly number[],
  season: number | undefined,
  schema: PlayerListSchema<Player>,
  toRow: (player: Player) => VendorRosterRow | null,
): Promise<FeedRows<ProviderRosterPlayer>> {
  const players: VendorRows<Player> = { rows: [], unread: [] };
  for (const teamId of teamIds) {
    const team = await client.getRows(path, { team_id: teamId, season }, schema.shape.data.element);
    players.rows.push(...team.rows);
    players.unread.push(...team.unread);
  }
  return toRoster(players, path, toRow);
}
