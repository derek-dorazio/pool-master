import { expect } from '@jest/globals';
import { ProviderEventIdKind, Sport, StartPrecision } from '../../../../packages/shared/domain';
import { weekEventDetail } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/week-event-detail';
import type { ProviderScheduledGame } from '../../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { timed } from '../../../support/timed-starts';

// A rating window's week event as the feed reads it (#2030, 26.4d): its dates span the starts of
// the week's games that have one, and a week with no dated game has nothing to read.

const MONDAY = new Date('2025-10-20T23:00:00Z');
const FRIDAY = new Date('2025-10-24T23:30:00Z');

function game(providerGameId: string, scheduledAt: Date | null): ProviderScheduledGame {
  return { games: [{ providerGameId, gameNumber: 1 }], teams: { homeExternalId: '1', awayExternalId: '2' }, scheduledAt: scheduledAt === null ? null : timed(scheduledAt) };
}

describe('weekEventDetail', () => {
  it('dates a week event from the first to the last start of its games, leaving a game with no start out of the dates but keeping it in the event', () => {
    const games = [game('g-2', FRIDAY), game('g-tbd', null), game('g-1', MONDAY)];

    const detail = weekEventDetail({ providerSeasonId: '2025', sport: Sport.BASKETBALL, participants: [], unreadGames: [], games });

    expect(detail).toMatchObject({ externalId: '2025', idKind: ProviderEventIdKind.SEASON_SLATE, startDate: MONDAY, end: { at: FRIDAY, precision: StartPrecision.DATE_TIME }, providerSlots: [], games });
  });

  it('reads nothing for a week whose only game has no start yet, since it has no dates to stand on', () => {
    expect(weekEventDetail({ providerSeasonId: '2025', sport: Sport.BASKETBALL, participants: [], unreadGames: [], games: [game('g-tbd', null)] })).toBeNull();
  });
});
