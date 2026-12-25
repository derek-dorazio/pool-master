/**
 * Prisma adapter for the roster sync's port (#2025): a league's roster rows for a Season
 * (`sport_league_season_team_roster_players`), the players they name and those players' feed ids.
 */

import type { RosteredPlayer, RosterIds, RosterPositionCode, RosterWrite, SportLeagueRosterRepository } from '@poolmaster/shared/db';
import { ParticipantStatus, ParticipantType, PositionProviderCodeMeaning, type ProviderCode } from '@poolmaster/shared/domain';
import { createParticipants, updateParticipant } from './prisma-sport-league-participant-repository';
import { backgroundJobsInsert } from './prisma-background-job-repository';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import { ourKeysMappingsOfLeague, ourKeysParticipantRows } from './prisma-sync-provider';
import type { RowLocks } from './row-locks';
import type { RepositoryClient } from '../core/repository-client';

export class PrismaSportLeagueRosterRepository implements SportLeagueRosterRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findPlayersOfTeams(input: { sportLeagueId: string; sportLeagueSeasonId: string; teamIds: readonly string[] }): Promise<RosteredPlayer[]> {
    if (input.teamIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      // The teams' players, through each team's row in the Season (#2337), at a position a field
      // picks: the roster holds the others too (#3715).
      where: { sportLeagueId: input.sportLeagueId, sportLeagueSeasonId: input.sportLeagueSeasonId, seasonTeam: { participantId: { in: [...input.teamIds] } }, position: { isFieldEligible: true } },
      select: { participantId: true, seasonTeam: { select: { participantId: true } } },
    });
    return rows.map((row) => ({ playerParticipantId: row.participantId, teamId: row.seasonTeam.participantId }));
  }

  async findPositionCodes(sportLeagueProviderMappingId: string): Promise<RosterPositionCode[]> {
    const rows = await this.prisma.sportLeaguePositionProviderMapping.findMany({
      where: { sportLeagueProviderMappingId },
      select: { providerCode: true, meaning: true, sportLeaguePositionId: true, position: { select: { isFieldEligible: true } } },
    });
    return rows.map((row): RosterPositionCode => {
      if (row.meaning === PositionProviderCodeMeaning.STATES_NO_POSITION) return { providerCode: row.providerCode, meaning: PositionProviderCodeMeaning.STATES_NO_POSITION };
      // The database check holds the position set exactly when the code names one.
      if (row.sportLeaguePositionId === null || row.position === null) throw new Error(`Position code ${row.providerCode} names a position but has none.`);
      return { providerCode: row.providerCode, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: row.sportLeaguePositionId, isFieldEligible: row.position.isFieldEligible };
    });
  }

  async findRosterIds(input: {
    sportLeagueId: string;
    sportLeagueSeasonId: string;
    providerCode: ProviderCode;
    teamExternalIds: readonly string[];
    playerExternalIds: readonly string[];
  }): Promise<RosterIds> {
    const { id: providerId } = await this.prisma.provider.findUniqueOrThrow({ where: { code: input.providerCode }, select: { id: true } });
    const [teams, players] = await Promise.all([
      // A team is a TEAM participant of the league mapped from the feed's id, and is in the Season
      // when it has a row in the Season's team list (#2337); a mapped team without one is #2422.
      input.teamExternalIds.length === 0 ? [] : this.prisma.sportLeagueParticipantProviderMapping.findMany({
        where: {
          sportLeagueId: input.sportLeagueId,
          providerId,
          participantType: ParticipantType.TEAM,
          externalId: { in: [...input.teamExternalIds] },
        },
        select: {
          externalId: true,
          participantId: true,
          participant: { select: { seasonTeams: { where: { sportLeagueSeasonId: input.sportLeagueSeasonId }, select: { id: true } } } },
        },
      }),
      input.playerExternalIds.length === 0 ? [] : this.prisma.sportLeagueParticipantProviderMapping.findMany({
        where: {
          sportLeagueId: input.sportLeagueId,
          providerId,
          participantType: ParticipantType.INDIVIDUAL,
          externalId: { in: [...input.playerExternalIds] },
        },
        select: { externalId: true, participantId: true, participant: { select: { name: true } } },
      }),
    ]);
    const rows = players.length === 0 ? [] : await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { sportLeagueSeasonId: input.sportLeagueSeasonId, participantId: { in: players.map((player) => player.participantId) } },
      select: { participantId: true, seasonTeamId: true, sportLeaguePositionId: true },
    });
    return {
      providerId,
      seasonTeamIdByExternalId: new Map(teams.flatMap((team) => team.participant.seasonTeams.map((row) => [team.externalId, row.id] as const))),
      participantIdByTeamExternalId: new Map(teams.map((team) => [team.externalId, team.participantId])),
      playerByExternalId: new Map(players.map((player) => [player.externalId, { participantId: player.participantId, name: player.participant.name }])),
      rowByPlayerId: new Map(rows.map((row) => [row.participantId, { seasonTeamId: row.seasonTeamId, sportLeaguePositionId: row.sportLeaguePositionId }])),
    };
  }

  async applyRoster(write: RosterWrite): Promise<void> {
    // A row's team is one of its own Season's teams: the Season team key refuses any other (#2337).
    const { sportLeagueId, sportLeagueSeasonId, providerId, seenAt } = write;
    // Each new player's own id at every other provider naming our keys the league reads (#3288 slice c3).
    const ourKeys = write.newPlayers.length === 0 ? [] : await ourKeysMappingsOfLeague(this.prisma, sportLeagueId);
    await this.prisma.$transaction([
      // The rows this write moves or marks seen, locked first in id order (#3302): the rating job
      // writes the same rows, and a writer taking them in its own order would deadlock with it.
      this.locks.seasonRosterRowsOfPlayers(sportLeagueSeasonId, [...new Set([...write.movedRows.map((row) => row.participantId), ...write.seenPlayerIds])]),
      createParticipants(this.prisma, write.newPlayers.map((player) => ({
        id: player.participantId,
        sportLeagueId,
        participantType: ParticipantType.INDIVIDUAL,
        name: player.name,
        status: ParticipantStatus.ACTIVE,
      }))),
      this.prisma.sportLeagueParticipantProviderMapping.createMany({
        data: [...write.newPlayers.map((player) => ({
          participantId: player.participantId,
          sportLeagueId,
          participantType: ParticipantType.INDIVIDUAL,
          providerId,
          externalId: player.externalId,
          lastSeenAt: seenAt,
        })), ...ourKeysParticipantRows(ourKeys, write.newPlayers.map((player) => ({ participantId: player.participantId, sportLeagueId, participantType: ParticipantType.INDIVIDUAL })), providerId)],
      }),
      // The players one roster renames, each row its own value (waits on #2835).
      ...write.renamedPlayers.map((player) => updateParticipant(this.prisma, player.participantId, { name: player.name })),
      // A Season's first roster is every player's row at once: one statement, however many.
      this.prisma.sportLeagueSeasonTeamRosterPlayer.createMany({
        data: write.newRows.map((row) => ({ sportLeagueId, sportLeagueSeasonId, ...row, lastSeenAt: seenAt })),
      }),
      // poolmaster-allow-query-in-loop: the players one sync sees traded or moved to another position (few), each row its own value (waits on #2835)
      ...write.movedRows.map((row) => this.prisma.sportLeagueSeasonTeamRosterPlayer.update({
        where: { sportLeagueSeasonId_participantId: { sportLeagueSeasonId, participantId: row.participantId } },
        data: { seasonTeamId: row.seasonTeamId, sportLeaguePositionId: row.sportLeaguePositionId },
      })),
      this.prisma.sportLeagueParticipantProviderMapping.updateMany({
        where: { sportLeagueId, providerId, participantType: ParticipantType.INDIVIDUAL, participantId: { in: [...write.seenPlayerIds] } },
        data: { lastSeenAt: seenAt },
      }),
      this.prisma.sportLeagueSeasonTeamRosterPlayer.updateMany({
        where: { sportLeagueSeasonId, participantId: { in: [...write.seenPlayerIds] } },
        data: { lastSeenAt: seenAt },
      }),
      backgroundJobsInsert(this.prisma, write.jobs),
    ]);
    // What the names did to the standing overrides of them (#3285), in the caller's unit of work with the names.
    await applyAdminOverrideSyncEffects(this.prisma, write.enterableFacts.overrideEffects, write.enterableFacts.at);
  }
}
