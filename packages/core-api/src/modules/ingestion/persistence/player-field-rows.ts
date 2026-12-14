/**
 * The players of an event's field (#2025 part C): a row per
 * rostered player of each field team, pointing at the team's row, in a league that offers a
 * contest picking players. The field sync writes them after the team rows of a draft event, from
 * the event Season's roster rows, which the roster sync keeps. Team rows and every field check,
 * count, tier and price read the rows with no team row; these rows never enter them.
 */

import { SportEventParticipantStatus, type PrismaClient } from '@prisma/client';
import { PLAYER_PICK_CONTEST_TYPES } from '@poolmaster/shared/domain';
import { backgroundJobsInsert } from '../../../adapters/prisma-background-job-repository';
import { forgettingFieldRows } from '../../../adapters/field-rows';
import { createFieldRows, updateFieldRowsWhere } from '../../../adapters/sport-event-participant-status';
import { DomainEventType } from '../../domain-events/domain-event';
import type { DomainEvents } from '../../domain-events/domain-events';

/** What the write did to the event's player rows. */
export interface PlayerFieldRowWrite {
  created: number;
  moved: number;
  withdrawn: number;
}

const NOTHING: PlayerFieldRowWrite = { created: 0, moved: 0, withdrawn: 0 };

/**
 * Whether a sport league builds player rows on its events' fields: it does when it has an active
 * contest template of a contest type that picks players (`PLAYER_PICK_CONTEST_TYPES`). The field
 * sync asks it once per event.
 */
async function leagueBuildsPlayerFieldRows(prisma: PrismaClient, sportLeagueId: string): Promise<boolean> {
  const template = await prisma.contestConfigTemplate.findFirst({
    where: { sportLeagueId, contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] }, active: true },
    select: { id: true },
  });
  return template !== null;
}

/**
 * Writes a draft event's player rows from its Season's roster, in a fixed number of statements
 * whatever the size of the field: the event's rows in one read, the roster rows of its field teams
 * (those not withdrawn) in one, and the writes in one transaction. A rostered player with no row
 * gets one on their team's row; a player whose roster team changed, or whose withdrawn row is back
 * on a field team's roster, moves to that team's row and is active; a player on no field team's
 * roster any more is withdrawn. Nothing is deleted, as for team rows. Roster rows hold only the
 * positions a field keeps, so every roster row is a player of the field. A write that changes any
 * row carries PLAYER_FIELD_ROWS_WRITTEN's follow-ups (#2028: the league's players are rated).
 * A player row's status follows the feed's team lists, whatever it was: a listed player is ACTIVE
 * on their team and an unlisted one WITHDRAWN (`SPORT_EVENT_PARTICIPANT_STATUS_MOVES` is any to any).
 */
export async function writePlayerFieldRows(
  prisma: PrismaClient,
  input: { sportEventId: string; sportLeagueId: string; sportLeagueSeasonId: string },
  domainEvents: Pick<DomainEvents, 'collect'>,
): Promise<PlayerFieldRowWrite> {
  const { sportEventId, sportLeagueId, sportLeagueSeasonId } = input;
  if (!(await leagueBuildsPlayerFieldRows(prisma, sportLeagueId))) return NOTHING;

  const rows = await prisma.sportEventParticipant.findMany({
    where: { sportEventId },
    select: { id: true, participantId: true, status: true, teamSportEventParticipantId: true },
  });
  const teamRowIdByParticipantId = new Map(rows
    .filter((row) => row.teamSportEventParticipantId === null && row.status !== SportEventParticipantStatus.WITHDRAWN)
    .map((row) => [row.participantId, row.id]));
  const playerRows = rows.filter((row) => row.teamSportEventParticipantId !== null);
  const roster = teamRowIdByParticipantId.size === 0 ? [] : await prisma.sportLeagueSeasonParticipantTeam.findMany({
    // The field teams' players, through each team's row in the Season (#2337).
    where: { sportLeagueId, sportLeagueSeasonId, seasonTeam: { participantId: { in: [...teamRowIdByParticipantId.keys()] } } },
    select: { participantId: true, seasonTeam: { select: { participantId: true } } },
  });
  const teamRowIdByPlayerId = new Map(roster.map((row) => [row.participantId, teamRowIdByParticipantId.get(row.seasonTeam.participantId) as string]));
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
  await forgettingFieldRows(() => prisma.$transaction([
    ...(toCreate.length === 0 ? [] : [createFieldRows(prisma, toCreate.map(([participantId, teamSportEventParticipantId]) => ({ sportEventId, participantId, teamSportEventParticipantId })))]),
    // One statement per team row gaining players, in one transaction (waits on #2835).
    ...[...movedIdsByTeamRowId].map(([teamSportEventParticipantId, ids]) => updateFieldRowsWhere(
      prisma,
      { id: { in: ids } },
      { teamSportEventParticipantId, status: SportEventParticipantStatus.ACTIVE },
    )),
    ...(toWithdraw.length === 0 ? [] : [updateFieldRowsWhere(prisma, { id: { in: toWithdraw } }, { status: SportEventParticipantStatus.WITHDRAWN })]),
    ...(followUps.jobs.length === 0 ? [] : [backgroundJobsInsert(prisma, followUps.jobs)]),
  ]));
  followUps.queued();
  return { created: toCreate.length, moved, withdrawn: toWithdraw.length };
}
