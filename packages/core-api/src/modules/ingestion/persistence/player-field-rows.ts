/**
 * The players of an event's field (#2025 part C): a row per
 * rostered player of each field team, pointing at the team's row, in a league that offers a
 * contest picking players. The field sync writes them after the team rows of a draft event, from
 * the event Season's roster rows, which the roster sync keeps. Team rows and every field check,
 * count, tier and price read the rows with no team row; these rows never enter them.
 */

import type { BracketSeatRepository, ContestConfigTemplateRepository, SportEventParticipantRepository, SportLeagueRosterRepository } from '@poolmaster/shared/db';
import { PLAYER_PICK_CONTEST_TYPES, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { DomainEventType } from '../../domain-events/domain-event';
import type { DomainEvents } from '../../domain-events/domain-events';

/** What the write did to the event's player rows. */
export interface PlayerFieldRowWrite {
  created: number;
  moved: number;
  withdrawn: number;
}

const NOTHING: PlayerFieldRowWrite = { created: 0, moved: 0, withdrawn: 0 };

/** What a player row write reads and writes through. */
export interface PlayerFieldRowPorts {
  contestConfigTemplates: Pick<ContestConfigTemplateRepository, 'findOfferedContestTypes'>;
  sportEventParticipants: Pick<SportEventParticipantRepository, 'findRowLinks' | 'writePlayerRows'>;
  sportLeagueRosters: Pick<SportLeagueRosterRepository, 'findFieldPlayersOfSeasonTeams'>;
  /** The field teams' rows in the Season's team list, which the roster rows name. */
  bracketSeats: Pick<BracketSeatRepository, 'findSeasonTeamIdsOf'>;
}

/**
 * Whether a sport league builds player rows on its events' fields: it does when it has an active
 * contest template of a contest type that picks players (`PLAYER_PICK_CONTEST_TYPES`). The field
 * sync asks it once per event.
 */
async function leagueBuildsPlayerFieldRows(ports: PlayerFieldRowPorts, sportLeagueId: string): Promise<boolean> {
  const offered = (await ports.contestConfigTemplates.findOfferedContestTypes([sportLeagueId])).get(sportLeagueId) ?? [];
  return offered.some((contestType) => PLAYER_PICK_CONTEST_TYPES.includes(contestType));
}

/**
 * Writes a draft event's player rows from its Season's roster, in a fixed number of statements
 * whatever the size of the field: the event's rows in one read, its field teams' Season team rows
 * (those not withdrawn) in one, their roster rows in one, and the writes in the caller's unit of work. A rostered player with no row
 * gets one on their team's row; a player whose roster team changed, or whose withdrawn row is back
 * on a field team's roster, moves to that team's row and is active; a player on no field team's
 * roster any more is withdrawn. Nothing is deleted, as for team rows. Roster rows hold only the
 * positions a field keeps, so every roster row is a player of the field. A write that changes any
 * row carries PLAYER_FIELD_ROWS_WRITTEN's follow-ups (#2028: the league's players are rated).
 */
export async function writePlayerFieldRows(
  ports: PlayerFieldRowPorts,
  input: { sportEventId: string; sportLeagueId: string; sportLeagueSeasonId: string },
  domainEvents: Pick<DomainEvents, 'collect'>,
): Promise<PlayerFieldRowWrite> {
  const { sportEventId, sportLeagueId, sportLeagueSeasonId } = input;
  if (!(await leagueBuildsPlayerFieldRows(ports, sportLeagueId))) return NOTHING;

  const rows = await ports.sportEventParticipants.findRowLinks(sportEventId);
  const teamRowIdByParticipantId = new Map(rows
    .filter((row) => row.teamSportEventParticipantId === null && row.status !== SportEventParticipantStatus.WITHDRAWN)
    .map((row) => [row.participantId, row.id]));
  const playerRows = rows.filter((row) => row.teamSportEventParticipantId !== null);
  const seasonTeamIds = await ports.bracketSeats.findSeasonTeamIdsOf(sportLeagueSeasonId, [...teamRowIdByParticipantId.keys()]);
  const teamRowIdBySeasonTeamId = new Map([...teamRowIdByParticipantId].flatMap(([participantId, teamRowId]) => {
    const seasonTeamId = seasonTeamIds.get(participantId);
    return seasonTeamId === undefined ? [] : [[seasonTeamId, teamRowId] as const];
  }));
  const roster = await ports.sportLeagueRosters.findFieldPlayersOfSeasonTeams(sportLeagueSeasonId, [...teamRowIdBySeasonTeamId.keys()]);
  const teamRowIdByPlayerId = new Map(roster.map((row) => [row.playerParticipantId, teamRowIdBySeasonTeamId.get(row.seasonTeamId) as string]));
  const playerRowByPlayerId = new Map(playerRows.map((row) => [row.participantId, row]));

  const toCreate = [...teamRowIdByPlayerId].filter(([playerId]) => !playerRowByPlayerId.has(playerId));
  // Moves grouped by the team row they move to, so a write is one statement per team gaining a player.
  const movedIdsByTeamRowId = new Map<string, string[]>();
  for (const row of playerRows) {
    const teamRowId = teamRowIdByPlayerId.get(row.participantId);
    if (teamRowId === undefined) continue;
    if (teamRowId === row.teamSportEventParticipantId && row.status !== SportEventParticipantStatus.WITHDRAWN) continue;
    movedIdsByTeamRowId.set(teamRowId, [...(movedIdsByTeamRowId.get(teamRowId) ?? []), row.id]);
  }
  const toWithdraw = playerRows
    .filter((row) => !teamRowIdByPlayerId.has(row.participantId) && row.status !== SportEventParticipantStatus.WITHDRAWN)
    .map((row) => row.id);

  const moved = [...movedIdsByTeamRowId.values()].reduce((sum, ids) => sum + ids.length, 0);
  if (toCreate.length === 0 && moved === 0 && toWithdraw.length === 0) return NOTHING;
  const followUps = await domainEvents.collect({ type: DomainEventType.PLAYER_FIELD_ROWS_WRITTEN, sportLeagueId, sportEventId });
  await ports.sportEventParticipants.writePlayerRows({
    sportEventId,
    created: toCreate.map(([participantId, teamSportEventParticipantId]) => ({ participantId, teamSportEventParticipantId })),
    moved: [...movedIdsByTeamRowId].map(([teamSportEventParticipantId, ids]) => ({ teamSportEventParticipantId, ids })),
    withdrawn: toWithdraw,
  }, followUps.jobs);
  followUps.queued();
  return { created: toCreate.length, moved, withdrawn: toWithdraw.length };
}
