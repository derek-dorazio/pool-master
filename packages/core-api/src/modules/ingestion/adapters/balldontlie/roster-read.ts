/**
 * The one roster read every league's reader uses (#2025, #2777): a league's active players, every
 * page of its players endpoint, each mapped to a roster row the same way. A league's contract says
 * only which of its vendor fields hold the player's position code and team (the vendor's spelling
 * for that endpoint); which codes count and what they mean are the league's position mappings
 * (`SportLeaguePositionProviderMapping`), which the roster sync reads.
 */

import type { z } from 'zod';
import type { ProviderRosterPlayer } from '../../core/provider-interface';
import { BalldontlieContractError, type BalldontlieClient, type BalldontliePage, type BalldontlieQuery } from './balldontlie-client';
import { participantFeedId } from './participant-feed-id';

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
 * A vendor player as a roster row: an id and a name are required (a row missing either is a broken
 * reply, refused naming the endpoint); a missing team or position code is null, and so is the team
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

/**
 * A league's roster: every page of its players endpoint (`path`, asked with `query`), each player
 * through `toRow` and the one shared mapping. An active players endpoint takes no season: it lists
 * the vendor's current players, so it answers for the league's current Season, the only one the
 * roster sync reads.
 */
export async function readRoster<Player>(
  client: BalldontlieClient,
  path: string,
  query: BalldontlieQuery,
  schema: z.ZodType<BalldontliePage<Player>>,
  toRow: (player: Player) => VendorRosterRow,
): Promise<ProviderRosterPlayer[]> {
  const players = await client.getAllPages(path, query, schema);
  return players.map((player) => toProviderRosterPlayer(toRow(player), path));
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
  schema: z.ZodType<{ data: Player[] }>,
  toRow: (player: Player) => VendorRosterRow | null,
): Promise<ProviderRosterPlayer[]> {
  const players: ProviderRosterPlayer[] = [];
  for (const teamId of teamIds) {
    const page = await client.get(path, { team_id: teamId, season }, schema);
    for (const player of page.data) {
      const row = toRow(player);
      if (row !== null) players.push(toProviderRosterPlayer(row, path));
    }
  }
  return players;
}
