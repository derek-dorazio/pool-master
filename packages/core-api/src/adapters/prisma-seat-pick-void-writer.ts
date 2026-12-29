/** Prisma adapter for SeatPickVoidWriter (10h.2f.2): the picks a play-in link's correction voids. */

import { PrismaPredictionVoidReason } from '@prisma/client';
import type { SeatPickVoidWriter } from '@poolmaster/shared/db';
import type { ClientFor } from '../composition/model-owners';

export class PrismaSeatPickVoidWriter implements SeatPickVoidWriter {
  constructor(private readonly prisma: ClientFor<'contests'>) {}

  async voidPicksOfSeats(seasonSeatIds: readonly string[], at: Date): Promise<number> {
    if (seasonSeatIds.length === 0) return 0;
    const { count } = await this.prisma.contestEntryRoundMatchPrediction.updateMany({
      where: { fedSeasonSeatId: { in: [...seasonSeatIds] }, voidedAt: null },
      data: { voidedAt: at, voidReason: PrismaPredictionVoidReason.PLAY_IN_LINK_CHANGED },
    });
    return count;
  }
}
