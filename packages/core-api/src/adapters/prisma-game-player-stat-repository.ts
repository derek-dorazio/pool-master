/**
 * Prisma adapter for the box score writer's port (#2026): a Game's player stat rows
 * (`sport_event_round_match_game_player_stats`), its Match's sides, and the players and teams a
 * box score's feed ids name.
 */

import type { Prisma } from '@prisma/client';
import type { FinalBoxScoreAwaitedGame, GamePlayerStatRepository, GamePlayerStatRow, StatGame, StatPlayer, StoredGamePlayerStatRow } from '@poolmaster/shared/db';
import { kindMappingOf, kindSyncSelect } from './prisma-sync-provider';
import { ContestStatus, MatchStatus, type SportStat, ParticipantType, PLAYER_PICK_CONTEST_TYPES, ProviderSyncKind, type EnterableFactsWrite, type ProviderCode } from '@poolmaster/shared/domain';
import { applyAdminOverrideSyncEffects } from './prisma-admin-override-repository';
import { NOT_TEST_EVENT } from './prisma-synced-event';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/** A settled contest picking players: a change to the stats of a Game it covers is raised, not scored. */
const SETTLED_PLAYER_PICK_CONTEST: Prisma.ContestWhereInput = { contestType: { in: [...PLAYER_PICK_CONTEST_TYPES] }, status: ContestStatus.COMPLETED };

export class PrismaGamePlayerStatRepository implements GamePlayerStatRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findStatGames(input: { sportLeagueId: string; providerCode: ProviderCode | null; sportEventRoundMatchGameIds: readonly string[] }): Promise<StatGame[]> {
    if (input.sportEventRoundMatchGameIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: { id: { in: [...input.sportEventRoundMatchGameIds] }, match: { sportEvent: { sportLeagueId: input.sportLeagueId } } },
      select: {
        id: true,
        sportEventId: true,
        sportEventRoundMatchId: true,
        completedAt: true,
        finalBoxScoreAt: true,
        // A test Game's write names no provider, so no Game's provider id is read.
        providerMappings: { where: input.providerCode === null ? { id: { in: [] } } : { sportLeagueProviderMapping: { providerLeague: { provider: { code: input.providerCode } } } }, select: { externalId: true } },
        match: {
          select: {
            sportEvent: { select: { sportLeagueId: true, sportLeagueSeasonId: true } },
            sides: { select: { id: true, sportEventParticipant: { select: { participantId: true } } } },
          },
        },
        eventSlot: { select: { seasonSlot: { select: { id: true, contestSlots: { where: { contest: SETTLED_PLAYER_PICK_CONTEST }, select: { id: true }, take: 1 } } } } },
      },
    });
    return games.map((game) => ({
      sportEventRoundMatchGameId: game.id,
      sportEventRoundMatchId: game.sportEventRoundMatchId,
      sportEventId: game.sportEventId,
      sportLeagueId: game.match.sportEvent.sportLeagueId,
      sportLeagueSeasonId: game.match.sportEvent.sportLeagueSeasonId,
      providerGameId: game.providerMappings[0]?.externalId ?? null,
      sides: game.match.sides.map((side) => ({ sportEventRoundMatchSideId: side.id, participantId: side.sportEventParticipant?.participantId ?? null })),
      seasonSlotId: game.eventSlot.seasonSlot.id,
      coveredBySettledPlayerPickContest: game.eventSlot.seasonSlot.contestSlots.length > 0,
      completedAt: game.completedAt,
      finalBoxScoreRead: game.finalBoxScoreAt !== null,
    }));
  }

  async findLatestFinalBoxScoreAt(seasonSlotIds: readonly string[]): Promise<Date | null> {
    if (seasonSlotIds.length === 0) return null;
    // The event slot's season-slot key leads on its Season, so the Seasons go in the filter too.
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { id: { in: [...seasonSlotIds] } },
      select: { id: true, sportLeagueSeasonId: true },
    });
    if (slots.length === 0) return null;
    const latest = await this.prisma.sportEventRoundMatchGame.aggregate({
      where: { OR: slots.map((slot) => ({ eventSlot: { sportLeagueSeasonId: slot.sportLeagueSeasonId, sportLeagueSeasonCompetitionSlotId: slot.id } })) },
      _max: { finalBoxScoreAt: true },
    });
    return latest._max.finalBoxScoreAt;
  }

  async findFinalBoxScoreAwaitedGames(seasonSlotIds: readonly string[]): Promise<FinalBoxScoreAwaitedGame[]> {
    if (seasonSlotIds.length === 0) return [];
    const games = await this.prisma.sportEventRoundMatchGame.findMany({
      where: {
        status: MatchStatus.COMPLETED,
        finalBoxScoreAt: null,
        movedToGameId: null,
        eventSlot: { sportLeagueSeasonCompetitionSlotId: { in: [...seasonSlotIds] }, sportEvent: NOT_TEST_EVENT },
      },
      select: {
        id: true,
        sportEventId: true,
        completedAt: true,
        providerMappings: { select: { sportLeagueProviderMappingId: true, externalId: true } },
        eventSlot: {
          select: {
            sportLeagueSeasonCompetitionSlotId: true,
            sportEvent: {
              select: {
                sportLeagueId: true,
                sportLeague: {
                  select: {
                    // The provider its box score sync reads (#3288).
                    syncProviders: kindSyncSelect(ProviderSyncKind.BOX_SCORES, { id: true, providerLeague: { select: { finalBoxScoreWaitMinutes: true, provider: { select: { id: true, code: true, syncStart: true } } } } }),
                  },
                },
              },
            },
          },
        },
      },
      orderBy: [{ sportEventId: 'asc' }, { id: 'asc' }],
    });
    return games.flatMap((game) => {
      if (game.completedAt === null) return [];
      const selected = kindMappingOf(game.eventSlot.sportEvent.sportLeague.syncProviders);
      const providerLeague = selected?.providerLeague ?? null;
      return [{
        sportEventRoundMatchGameId: game.id,
        sportEventId: game.sportEventId,
        sportLeagueId: game.eventSlot.sportEvent.sportLeagueId,
        seasonSlotId: game.eventSlot.sportLeagueSeasonCompetitionSlotId,
        completedAt: game.completedAt,
        provider: providerLeague === null ? null : {
          providerId: providerLeague.provider.id,
          providerCode: providerLeague.provider.code,
          waitMinutes: providerLeague.finalBoxScoreWaitMinutes,
          syncStart: providerLeague.provider.syncStart,
          // The Game's id at its league's selected mapping (#2678).
          providerGameId: game.providerMappings.find((mapping) => mapping.sportLeagueProviderMappingId === selected?.id)?.externalId ?? null,
        },
      }];
    });
  }

  async findLeagueParticipantIds(input: { sportLeagueId: string; participantIds: readonly string[] }): Promise<Set<string>> {
    if (input.participantIds.length === 0) return new Set();
    const rows = await this.prisma.participant.findMany({ where: { sportLeagueId: input.sportLeagueId, id: { in: [...new Set(input.participantIds)] } }, select: { id: true } });
    return new Set(rows.map((row) => row.id));
  }

  async findStatPlayers(input: { sportLeagueId: string; providerCode: ProviderCode; playerExternalIds: readonly string[] }): Promise<Map<string, StatPlayer>> {
    const mappings = await this.findMappings(input.sportLeagueId, input.providerCode, ParticipantType.INDIVIDUAL, input.playerExternalIds);
    return new Map(mappings.map((mapping) => [mapping.externalId, { participantId: mapping.participantId }]));
  }

  async findStatTeams(input: { sportLeagueId: string; providerCode: ProviderCode; teamExternalIds: readonly string[] }): Promise<Map<string, string>> {
    const mappings = await this.findMappings(input.sportLeagueId, input.providerCode, ParticipantType.TEAM, input.teamExternalIds);
    return new Map(mappings.map((mapping) => [mapping.externalId, mapping.participantId]));
  }

  private async findMappings(sportLeagueId: string, providerCode: ProviderCode, participantType: ParticipantType, externalIds: readonly string[]): Promise<Array<{ externalId: string; participantId: string }>> {
    if (externalIds.length === 0) return [];
    return this.prisma.participantProviderMapping.findMany({
      where: { sportLeagueId, provider: { code: providerCode }, participantType, externalId: { in: [...new Set(externalIds)] } },
      select: { externalId: true, participantId: true },
    });
  }

  async findGameStats(sportEventRoundMatchGameIds: readonly string[]): Promise<StoredGamePlayerStatRow[]> {
    if (sportEventRoundMatchGameIds.length === 0) return [];
    return this.prisma.sportEventRoundMatchGamePlayerStat.findMany({
      where: { sportEventRoundMatchGameId: { in: [...sportEventRoundMatchGameIds] } },
      select: { id: true, sportEventRoundMatchId: true, sportEventRoundMatchGameId: true, sportEventRoundMatchSideId: true, participantId: true, stat: true, value: true },
    });
  }

  async removeStatRow(input: { sportEventRoundMatchGameId: string; statRowId: string }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.locks.gamePlayerStatsOf([input.sportEventRoundMatchGameId]);
      // The overrides that name the row first: their key refuses its delete.
      await tx.adminOverride.deleteMany({ where: { sportEventRoundMatchGamePlayerStatId: input.statRowId } });
      await tx.sportEventRoundMatchGamePlayerStat.deleteMany({ where: { id: input.statRowId, sportEventRoundMatchGameId: input.sportEventRoundMatchGameId } });
    });
  }

  async replaceGameStats(input: { sportLeagueId: string; sportEventRoundMatchGameIds: readonly string[]; rows: readonly GamePlayerStatRow[]; enterableFacts?: EnterableFactsWrite }): Promise<void> {
    if (input.sportEventRoundMatchGameIds.length === 0) return;
    const gameIds = [...input.sportEventRoundMatchGameIds];
    const named = new Set(gameIds);
    const stray = input.rows.find((row) => !named.has(row.sportEventRoundMatchGameId));
    if (stray !== undefined) throw new Error(`A stat row of Game ${stray.sportEventRoundMatchGameId} was given, which is not one of the Games named.`);
    // Only a row's own columns: a kept row the writer passes back carries its old id, which a fresh insert does not keep.
    const data = input.rows.map((row) => ({
      sportLeagueId: input.sportLeagueId,
      sportEventRoundMatchId: row.sportEventRoundMatchId,
      sportEventRoundMatchGameId: row.sportEventRoundMatchGameId,
      sportEventRoundMatchSideId: row.sportEventRoundMatchSideId,
      participantId: row.participantId,
      stat: row.stat,
      value: row.value,
    }));
    // Two reads of one Game's box score can overlap (a queued read is not held back by another
    // running for the same event), and each replaces the Game's whole set: without a lock the
    // second's insert meets the first's rows on the (game, player, stat) key (#2844). Each write
    // takes a transaction advisory lock per Game, in id order so two writes over several Games
    // cannot deadlock, and so runs after the other: the set of whichever write takes the lock last
    // stands, not necessarily the fresher read's, which the next read rewrites. An advisory lock,
    // not the Games' row locks: the score sync updates an event's Games in the feed's order, and
    // a row lock taken here in another order would deadlock with it. A hash collision only makes
    // two unrelated writes wait for each other.
    //
    // A row an override holds (#3284) is not deleted: its key refuses it. The rows left after the
    // delete are those, read once, and each is written in place where its value changes, a few at
    // most; every other row given is inserted.
    await this.prisma.$transaction(async (tx) => {
      await this.locks.gamePlayerStatsOf(gameIds);
      await tx.sportEventRoundMatchGamePlayerStat.deleteMany({ where: { sportEventRoundMatchGameId: { in: gameIds }, adminOverrides: { none: {} } } });
      const held = await tx.sportEventRoundMatchGamePlayerStat.findMany({
        where: { sportEventRoundMatchGameId: { in: gameIds } },
        select: { id: true, sportEventRoundMatchGameId: true, participantId: true, stat: true, value: true },
      });
      const heldByKey = new Map(held.map((row) => [statRowKey(row), row]));
      await tx.sportEventRoundMatchGamePlayerStat.createMany({ data: data.filter((row) => !heldByKey.has(statRowKey(row))) });
      for (const row of input.rows) {
        const stored = heldByKey.get(statRowKey(row));
        // A stat row an override holds, a few at most, written in place with what the writer sent:
        // the writer decided it against its override (`decideAutoWrite`) and sends the value that
        // decision writes, so only a fill the feed now states changes here.
        if (stored !== undefined && stored.value !== row.value) await updateHeldStatValue(tx, stored.id, row.value);
      }
      if (input.enterableFacts !== undefined) await applyAdminOverrideSyncEffects(tx, input.enterableFacts.overrideEffects, input.enterableFacts.at);
    });
  }
}

/** One held stat row's value, written in place (its key keeps the row: an override names it). */
async function updateHeldStatValue(tx: RepositoryTransactionClient, id: string, value: number): Promise<void> {
  await tx.sportEventRoundMatchGamePlayerStat.update({ where: { id }, data: { value } });
}

/** A stat row's key: its Game, player and stat, one row each. */
function statRowKey(row: { sportEventRoundMatchGameId: string; participantId: string; stat: SportStat }): string {
  return [row.sportEventRoundMatchGameId, row.participantId, row.stat].join('|');
}
