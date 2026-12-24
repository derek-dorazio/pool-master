/**
 * Prisma adapter for the SeasonCompetitionStatusRepository port (#2158): what a Season
 * competition's and a Season phase's status refresh reads, and their guarded writes. A test slot is
 * never read here: every read of slots is of real ones (`isTestData = false`).
 */

import type {
  SeasonCompetitionMove,
  SeasonCompetitionStatusRepository,
  SeasonCompetitionStatusState,
  SeasonPhaseStatusState,
} from '@poolmaster/shared/db';
import { SlotKind, type SeasonCompetitionStatusMove } from '@poolmaster/shared/domain';
import { moveSeasonCompetitionStatus, moveSeasonPhaseStatus } from './season-competition-status';
import type { RepositoryClient } from '../core/repository-client';

const REAL_SLOT = { isTestData: false } as const;

export class PrismaSeasonCompetitionStatusRepository implements SeasonCompetitionStatusRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findCompetition(seasonCompetitionId: string): Promise<SeasonCompetitionStatusState | null> {
    const row = await this.prisma.sportLeagueSeasonCompetition.findUnique({
      where: { id: seasonCompetitionId },
      select: {
        id: true,
        sportLeagueId: true,
        status: true,
        championParticipantId: true,
        seasonPhase: {
          select: {
            id: true,
            sportLeagueSeasonId: true,
            status: true,
            competitions: { where: { id: { not: seasonCompetitionId }, slots: { some: REAL_SLOT } }, select: { status: true }, orderBy: { id: 'asc' } },
          },
        },
        slots: {
          where: REAL_SLOT,
          select: {
            id: true,
            status: true,
            definition: { select: { slotKind: true } },
            eventSlot: {
              select: {
                sportEventId: true,
                rounds: {
                  select: {
                    matches: {
                      select: { sides: { select: { outcome: true, sportEventParticipant: { select: { participantId: true } } }, orderBy: { sideNumber: 'asc' } } },
                      orderBy: { id: 'asc' },
                    },
                  },
                },
              },
            },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (row === null) return null;
    return {
      seasonCompetitionId: row.id,
      sportLeagueId: row.sportLeagueId,
      seasonPhaseId: row.seasonPhase.id,
      phase: {
        seasonPhaseId: row.seasonPhase.id,
        sportLeagueId: row.sportLeagueId,
        sportLeagueSeasonId: row.seasonPhase.sportLeagueSeasonId,
        status: row.seasonPhase.status,
        otherPlayedCompetitionStatuses: row.seasonPhase.competitions.map((competition) => competition.status),
      },
      status: row.status,
      championParticipantId: row.championParticipantId,
      realSlotStatuses: row.slots.map((slot) => slot.status),
      finalSlots: row.slots.filter((slot) => slot.definition.slotKind === SlotKind.FINAL).map((slot) => ({
        seasonSlotId: slot.id,
        sportEventId: slot.eventSlot?.sportEventId ?? null,
        matches: (slot.eventSlot?.rounds ?? []).flatMap((round) => round.matches).map((match) => ({
          sides: match.sides.map((side) => ({ outcome: side.outcome, participantId: side.sportEventParticipant?.participantId ?? null })),
        })),
      })),
    };
  }

  async findCompetitionIdsOfEventFinals(sportEventIds: readonly string[]): Promise<string[]> {
    if (sportEventIds.length === 0) return [];
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { ...REAL_SLOT, eventSlot: { sportEventId: { in: [...sportEventIds] } }, definition: { slotKind: SlotKind.FINAL } },
      select: { sportLeagueSeasonCompetitionId: true },
      distinct: ['sportLeagueSeasonCompetitionId'],
      orderBy: { sportLeagueSeasonCompetitionId: 'asc' },
    });
    return slots.map((slot) => slot.sportLeagueSeasonCompetitionId);
  }

  async moveCompetitionStatus(seasonCompetitionId: string, move: SeasonCompetitionMove): Promise<boolean> {
    return moveSeasonCompetitionStatus(this.prisma, seasonCompetitionId, move);
  }

  async findPhase(seasonPhaseId: string): Promise<SeasonPhaseStatusState | null> {
    const row = await this.prisma.sportLeagueSeasonPhase.findUnique({
      where: { id: seasonPhaseId },
      select: {
        id: true,
        sportLeagueId: true,
        sportLeagueSeasonId: true,
        status: true,
        // A competition with no real slot has nothing to play, and never holds its phase open.
        competitions: { where: { slots: { some: REAL_SLOT } }, select: { status: true }, orderBy: { id: 'asc' } },
      },
    });
    if (row === null) return null;
    return {
      seasonPhaseId: row.id,
      sportLeagueId: row.sportLeagueId,
      sportLeagueSeasonId: row.sportLeagueSeasonId,
      status: row.status,
      playedCompetitionStatuses: row.competitions.map((competition) => competition.status),
    };
  }

  async movePhaseStatus(seasonPhaseId: string, move: SeasonCompetitionStatusMove): Promise<boolean> {
    return (await moveSeasonPhaseStatus(this.prisma, [seasonPhaseId], move)).length === 1;
  }

}
