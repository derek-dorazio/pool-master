/**
 * Prisma adapter for Season slot status (#2013): where a slot stands, and the guarded write that
 * moves its status, keeping the root admin who set it by hand (#2013). What an event has played in
 * its slots is the events owner's (`PrismaSlotPlayReader`).
 */

import { PrismaSeasonSlotStatus, type Prisma } from '@prisma/client';
import type { BackgroundJobRepository, EventSlotKey, EventSlotState, ProviderSyncFindingRepository, SeasonSlotSettleState, SeasonSlotState, SeasonSlotStatusMoveWrite, SeasonSlotStatusState, SlotStatusRepository, UnplayedSlotCandidate } from '@poolmaster/shared/db';
import { isSlotStatusSettled, SeasonSlotStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { moveSeasonSlotStatus, moveTestSlotStart, raiseSeasonSlotResultsRevision, type MovedSeasonSlot } from './season-slot-status';

/** A Season slot's own facts. */
const SLOT_STATE_SELECT = {
  id: true,
  sportLeagueId: true,
  sportLeagueSeasonId: true,
  sportLeagueSeasonCompetitionId: true,
  status: true,
  isTestData: true,
} as const satisfies Prisma.SportLeagueSeasonCompetitionSlotSelect;

function toSlotState(slot: Prisma.SportLeagueSeasonCompetitionSlotGetPayload<{ select: typeof SLOT_STATE_SELECT }>): SeasonSlotState {
  return {
    seasonSlotId: slot.id,
    sportLeagueSeasonId: slot.sportLeagueSeasonId,
    seasonCompetitionId: slot.sportLeagueSeasonCompetitionId,
    sportLeagueId: slot.sportLeagueId,
    status: slot.status,
    isTestData: slot.isTestData,
  };
}

/** What a slot's move is written beside: the jobs that follow it, and the findings a settle answers. */
export interface SlotStatusWriterDeps {
  readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>;
  readonly findings: Pick<ProviderSyncFindingRepository, 'resolveOpenOfSlotFinish'>;
}

export class PrismaSlotStatusRepository implements SlotStatusRepository {
  constructor(private readonly prisma: ClientFor<'sportCatalog'>, private readonly deps: SlotStatusWriterDeps) {}

  async findStates(seasonSlotIds: readonly string[]): Promise<SeasonSlotState[]> {
    if (seasonSlotIds.length === 0) return [];
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [...seasonSlotIds] } }, select: SLOT_STATE_SELECT });
    return rows.map(toSlotState);
  }

  async findEventSlots(sportEventId: string): Promise<EventSlotState[]> {
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { eventSlot: { sportEventId } }, select: SLOT_STATE_SELECT, orderBy: { eventSlot: { id: 'asc' } } });
    return rows.map((row) => ({ ...toSlotState(row), sportEventId }));
  }

  async findSlots(slots: readonly EventSlotKey[]): Promise<EventSlotState[]> {
    if (slots.length === 0) return [];
    // A slot is played by one event at most, so each row is the one of the key that names its slot.
    const eventOf = new Map(slots.map(({ sportEventId, seasonSlotId }) => [seasonSlotId, sportEventId]));
    const rows = await this.prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { OR: slots.map(({ sportEventId, seasonSlotId }) => ({ id: seasonSlotId, eventSlot: { sportEventId } })) },
      select: SLOT_STATE_SELECT,
      orderBy: { eventSlot: { id: 'asc' } },
    });
    return rows.flatMap((row) => {
      const sportEventId = eventOf.get(row.id);
      return sportEventId === undefined ? [] : [{ ...toSlotState(row), sportEventId }];
    });
  }

  async findSeasonSlot(seasonSlotId: string): Promise<SeasonSlotStatusState | null> {
    // One statement: the slot with its Season's schedule state (#3505).
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      relationLoadStrategy: 'join',
      where: { id: seasonSlotId },
      select: { ...SLOT_STATE_SELECT, season: { select: { scheduleState: true } } },
    });
    return slot === null ? null : { ...toSlotState(slot), seasonScheduleState: slot.season.scheduleState };
  }

  async findSettleState(seasonSlotId: string): Promise<SeasonSlotSettleState | null> {
    return this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({ where: { id: seasonSlotId }, select: { status: true, resultsRevision: true } });
  }

  async raiseResultsRevision(seasonSlotIds: readonly string[], at: Date): Promise<void> {
    if (seasonSlotIds.length === 0) return;
    await raiseSeasonSlotResultsRevision(this.prisma, seasonSlotIds, at);
  }

  async moveStatus(seasonSlotId: string, { movedAt, setBy, startsNow, ...move }: SeasonSlotStatusMoveWrite, jobs: readonly BackgroundJobRequest[]): Promise<boolean> {
    const moved = await moveSeasonSlotStatus(this.prisma, [seasonSlotId], move, setBy);
    if (moved.length === 0) return false;
    if (startsNow !== undefined) await moveTestSlotStart(this.prisma, seasonSlotId, startsNow);
    await this.resolveFinish(moved, move.to, movedAt);
    await this.deps.jobQueue.enqueueAll(jobs);
    return true;
  }

  async findUnplayedCandidate(seasonSlotId: string): Promise<UnplayedSlotCandidate | null> {
    const slot = await this.prisma.sportLeagueSeasonCompetitionSlot.findUnique({
      where: { id: seasonSlotId, ...UNPLAYED_CANDIDATE },
      select: { id: true, sportLeagueId: true, sportLeagueSeasonCompetitionId: true },
    });
    return slot === null ? null : { seasonSlotId: slot.id, sportLeagueId: slot.sportLeagueId, seasonCompetitionId: slot.sportLeagueSeasonCompetitionId };
  }

  async cancelUnplayed(seasonSlotId: string, cancelledAt: Date): Promise<boolean> {
    // The candidate check reads the slot by its id; the write is guarded by its status alone, as an
    // update filtering on the slot's event and contests would read their tables whole.
    if ((await this.findUnplayedCandidate(seasonSlotId)) === null) return false;
    const moved = await moveSeasonSlotStatus(this.prisma, [seasonSlotId], { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.CANCELLED });
    await this.resolveFinish(moved, SeasonSlotStatus.CANCELLED, cancelledAt);
    return moved.length > 0;
  }

  /**
   * A move to COMPLETED or CANCELLED settles the slots it moved, so their open findings resolve with
   * it, in the caller's unit of work (#3301). Only a real slot is covered, so only a real one can
   * hold the finding: a test slot's settle resolves none.
   */
  private async resolveFinish(moved: readonly MovedSeasonSlot[], to: SeasonSlotStatus, movedAt: Date): Promise<void> {
    if (!isSlotStatusSettled(to)) return;
    await this.deps.findings.resolveOpenOfSlotFinish(moved.filter((slot) => !slot.isTestData).map((slot) => slot.id), movedAt);
  }
}

/** A real, SCHEDULED Season slot no event plays and no contest covers: one the feed may cancel as unplayed (26.4c). */
const UNPLAYED_CANDIDATE = {
  status: PrismaSeasonSlotStatus.SCHEDULED,
  isTestData: false,
  eventSlot: { is: null },
  contestSlots: { none: {} },
} satisfies Prisma.SportLeagueSeasonCompetitionSlotWhereInput;
