/**
 * Prisma adapter for the SeasonCompetitionStatusRepository port (#2158): what a Season
 * competition's and a Season phase's status refresh reads, and their guarded writes. A test slot is
 * never read here: every read of slots is of real ones (`isTestData = false`).
 */

import type { PrismaClient } from '@prisma/client';
import type {
  SeasonCompetitionMove,
  SeasonCompetitionStatusRepository,
  SeasonCompetitionStatusState,
  SeasonPhaseStatusState,
} from '@poolmaster/shared/db';
import { SlotKind, type BackgroundJobRequest, type SeasonCompetitionStatus } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';

const REAL_SLOT = { isTestData: false } as const;

export class PrismaSeasonCompetitionStatusRepository implements SeasonCompetitionStatusRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findCompetition(seasonCompetitionId: string): Promise<SeasonCompetitionStatusState | null> {
    const row = await this.prisma.sportLeagueSeasonCompetition.findUnique({
      where: { id: seasonCompetitionId },
      select: {
        id: true,
        sportLeagueId: true,
        status: true,
        championParticipantId: true,
        seasonPhase: { select: { id: true } },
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

  async findCompetitionIdsOfEventFinals(sportEventId: string): Promise<string[]> {
    const slots = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { ...REAL_SLOT, eventSlot: { sportEventId }, definition: { slotKind: SlotKind.FINAL } },
      select: { sportLeagueSeasonCompetitionId: true },
      distinct: ['sportLeagueSeasonCompetitionId'],
      orderBy: { sportLeagueSeasonCompetitionId: 'asc' },
    });
    return slots.map((slot) => slot.sportLeagueSeasonCompetitionId);
  }

  async findCompetitionIdsOfSeason(sportLeagueSeasonId: string): Promise<string[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetition.findMany({
      where: { sportLeagueSeasonId },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  async moveCompetition(seasonCompetitionId: string, { from, to }: SeasonCompetitionMove, jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.sportLeagueSeasonCompetition.updateMany({
        where: { id: seasonCompetitionId, status: from.status, championParticipantId: from.championParticipantId },
        data: { status: to.status, championParticipantId: to.championParticipantId },
      });
      if (moved.count === 0) return false;
      await insertBackgroundJobs(tx, jobs);
      return true;
    });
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

  async movePhase(seasonPhaseId: string, { from, to }: { from: SeasonCompetitionStatus; to: SeasonCompetitionStatus }, jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.sportLeagueSeasonPhase.updateMany({ where: { id: seasonPhaseId, status: from }, data: { status: to } });
      if (moved.count === 0) return false;
      await insertBackgroundJobs(tx, jobs);
      return true;
    });
  }
}
