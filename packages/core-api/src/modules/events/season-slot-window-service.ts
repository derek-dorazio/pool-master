/**
 * A Season slot's date window, as a root admin sets it (#2149). A feed that names no place for its
 * games (college football's playoff rounds) has them placed by each Season slot's window: the
 * schedule's own published dates for that Season. A root admin reads them off the published
 * schedule and sets them here, rather than a migration per Season. The next events sync places by
 * the new window; nothing runs on the write.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import type { SlotWindow } from '@poolmaster/shared/domain';
import { SportEventError } from './errors';

export interface SeasonSlotWindowServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotWindowTarget' | 'setSlotWindow'>;
  logger?: FastifyBaseLogger;
}

export class SeasonSlotWindowService {
  constructor(private readonly deps: SeasonSlotWindowServiceDeps) {}

  /**
   * Sets a Season slot's window: from (inclusive), to (exclusive) and whether it is the published
   * dates (CONFIRMED) or a best guess (TENTATIVE). Its three parts are written together. A window
   * confirmed on a Season's last unconfirmed slot resolves the Season's SLOT_DATES_NEEDED finding on
   * the next events sync. 422 SEASON_SLOT_WINDOW_INVALID when it does not end after it starts;
   * 404 SEASON_SLOT_NOT_FOUND; 409 SEASON_SLOT_TAKES_NO_WINDOW for a slot the league's selected
   * provider does not place by date window.
   */
  async setWindow(seasonSlotId: string, window: SlotWindow, userId: string): Promise<SlotWindow> {
    if (window.endsAt.getTime() <= window.startsAt.getTime()) {
      throw new SportEventError('A slot\'s window must end after it starts.', 'SEASON_SLOT_WINDOW_INVALID', 422);
    }
    const target = await this.deps.seasons.findSlotWindowTarget(seasonSlotId);
    if (target === null) throw new SportEventError(`Season slot ${seasonSlotId} was not found.`, 'SEASON_SLOT_NOT_FOUND', 404);
    if (!target.placedByWindow) {
      throw new SportEventError(`Season slot ${seasonSlotId} is not placed by a date window, so it takes none.`, 'SEASON_SLOT_TAKES_NO_WINDOW', 409);
    }
    await this.deps.seasons.setSlotWindow(seasonSlotId, window);
    this.deps.logger?.info(
      { action: 'events.seasonSlotWindow.set', seasonSlotId, userId, startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), status: window.status },
      'A root admin set a Season slot\'s date window',
    );
    return window;
  }
}
