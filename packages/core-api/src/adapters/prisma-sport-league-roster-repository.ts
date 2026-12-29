/**
 * Prisma adapter for the roster sync's port (#2025): a league's roster rows for a Season
 * (`sport_league_season_team_roster_players`), the players they name and those players' feed ids.
 */

import type { RosteredPlayer, SeasonRosterRow, RosterIds, RosterWrite, SportLeagueRosterRepository } from '@poolmaster/shared/db';
import { ParticipantStatus, ParticipantType } from '@poolmaster/shared/domain';
import { createParticipants, updateParticipant, type ParticipantWriterDeps } from './prisma-sport-league-participant-repository';
import { ourKeysParticipantRows } from './prisma-sync-provider';
import type { ClientFor } from '../composition/model-owners';

export class PrismaSportLeagueRosterRepository implements SportLeagueRosterRepository {
  constructor(private readonly prisma: ClientFor<'participants'>, private readonly deps: ParticipantWriterDeps) {}

  async findFieldPlayersOfSeasonTeams(sportLeagueSeasonId: string, seasonTeamIds: readonly string[]): Promise<RosteredPlayer[]> {
    if (seasonTeamIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      // At a position a field picks: the roster holds the others too (#3715).
      where: { sportLeagueSeasonId, seasonTeamId: { in: [...seasonTeamIds] }, position: { isFieldEligible: true } },
      select: { participantId: true, seasonTeamId: true },
    });
    return rows.map((row) => ({ playerParticipantId: row.participantId, seasonTeamId: row.seasonTeamId }));
  }

  async findRowsOfSeason(sportLeagueSeasonId: string): Promise<SeasonRosterRow[]> {
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { sportLeagueSeasonId },
      select: { participantId: true, seasonTeamId: true, sportLeaguePositionId: true, lastSeenAt: true, rating: true, ratingAsOfSeasonSlotId: true },
    });
    return rows.map(({ sportLeaguePositionId, ...row }) => ({ ...row, positionId: sportLeaguePositionId }));
  }

  async findPositionIds(sportLeagueSeasonId: string, playerParticipantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (playerParticipantIds.length === 0) return new Map();
    const rows = await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({ where: { sportLeagueSeasonId, participantId: { in: [...playerParticipantIds] } }, select: { participantId: true, sportLeaguePositionId: true } });
    return new Map(rows.map((row) => [row.participantId, row.sportLeaguePositionId]));
  }

  async findRosterIds(input: {
    sportLeagueId: string;
    sportLeagueSeasonId: string;
    providerId: string;
    teamExternalIds: readonly string[];
    playerExternalIds: readonly string[];
  }): Promise<RosterIds> {
    const { providerId } = input;
    const [teams, players] = await Promise.all([
      // A team is a TEAM participant of the league mapped from the feed's id.
      input.teamExternalIds.length === 0 ? [] : this.prisma.sportLeagueParticipantProviderMapping.findMany({
        where: {
          sportLeagueId: input.sportLeagueId,
          providerId,
          participantType: ParticipantType.TEAM,
          externalId: { in: [...input.teamExternalIds] },
        },
        select: { externalId: true, participantId: true },
      }),
      input.playerExternalIds.length === 0 ? [] : this.prisma.sportLeagueParticipantProviderMapping.findMany({
        where: {
          sportLeagueId: input.sportLeagueId,
          providerId,
          participantType: ParticipantType.INDIVIDUAL,
          externalId: { in: [...input.playerExternalIds] },
        },
        select: { externalId: true, participantId: true },
      }),
    ]);
    const rows = players.length === 0 ? [] : await this.prisma.sportLeagueSeasonTeamRosterPlayer.findMany({
      where: { sportLeagueSeasonId: input.sportLeagueSeasonId, participantId: { in: players.map((player) => player.participantId) } },
      select: { participantId: true, seasonTeamId: true, sportLeaguePositionId: true },
    });
    return {
      participantIdByTeamExternalId: new Map(teams.map((team) => [team.externalId, team.participantId])),
      playerIdByExternalId: new Map(players.map((player) => [player.externalId, player.participantId])),
      rowByPlayerId: new Map(rows.map((row) => [row.participantId, { seasonTeamId: row.seasonTeamId, sportLeaguePositionId: row.sportLeaguePositionId }])),
    };
  }

  async applyRoster(write: RosterWrite): Promise<void> {
    // A row's team is one of its own Season's teams: the Season team key refuses any other (#2337).
    const { sportLeagueId, sportLeagueSeasonId, providerId, ourKeysProviderIds, seenAt } = write;
    await this.prisma.$transaction([
      // The rows this write moves or marks seen, locked first in id order (#3302): the rating job
      // writes the same rows, and a writer taking them in its own order would deadlock with it.
      this.deps.locks.seasonRosterRowsOfPlayers(sportLeagueSeasonId, [...new Set([...write.movedRows.map((row) => row.participantId), ...write.seenPlayerIds])]),
      createParticipants(this.prisma, write.newPlayers.map((player) => ({
        id: player.participantId,
        sportLeagueId,
        participantType: ParticipantType.INDIVIDUAL,
        name: player.name,
        status: ParticipantStatus.ACTIVE,
      }))),
      // Each new player's id at the roster's provider, and their own id at every other provider naming
      // our keys the league reads (#3288 slice c3).
      this.prisma.sportLeagueParticipantProviderMapping.createMany({
        data: [...write.newPlayers.map((player) => ({
          participantId: player.participantId,
          sportLeagueId,
          participantType: ParticipantType.INDIVIDUAL,
          providerId,
          externalId: player.externalId,
          lastSeenAt: seenAt,
        })), ...ourKeysParticipantRows(ourKeysProviderIds, write.newPlayers.map((player) => ({ participantId: player.participantId, sportLeagueId, participantType: ParticipantType.INDIVIDUAL })), providerId)],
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
    ]);
    await this.deps.jobQueue.enqueueAll(write.jobs);
    // What the names did to the standing overrides of them (#3285), in the caller's unit of work with the names.
    await this.deps.overrideSyncEffects.applySyncEffects(write.enterableFacts.overrideEffects, write.enterableFacts.at);
  }
}
