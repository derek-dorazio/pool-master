import { unreadGameOf } from '../../support/feed-rows';
import { GameSideStatus, ProviderCode, ProviderGameState, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import type { GameScoreUpdate, GolfRoundUpdate, RaceSessionUpdate } from '@poolmaster/shared/dto';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { FailedSyncRow } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { LiveScoreValidationError, usableLiveScoresOf } from '../../../packages/core-api/src/modules/ingestion/core/usable-live-scores';

// A provider's batch checked row by row (#4494): a row is what a result is decided on, so one that
// does not read is set aside and the rest are written.

const usable = (scores: ProviderLiveScores) => usableLiveScoresOf(scores, ProviderCode.BALLDONTLIE);
const unreadable = (entityType: FailedSyncRow['entityType'], externalId: string, error: string): FailedSyncRow => ({
  entityType, externalId, error, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, providerCode: ProviderCode.BALLDONTLIE,
});

describe('usableLiveScoresOf', () => {
  describe('a golf batch', () => {
    const round = (participantExternalId: string, number: number, strokes = 70): GolfRoundUpdate => ({ participantExternalId, round: number, strokes, scoreToPar: -2, status: GameSideStatus.FINISHED });
    const golf = (rounds: GolfRoundUpdate[], rest: Partial<Extract<ProviderLiveScores, { category: 'GOLF' }>> = {}): ProviderLiveScores => ({ category: 'GOLF', externalEventId: 'open', notStartedExternalIds: [], failedRows: [], rounds, ...rest });

    it('sets a golfer aside with every round of theirs when one does not read, as one failed row, and keeps the others', () => {
      const answer = usable(golf([round('rory', 1), round('rory', 2, -1), round('scottie', 1), round('scottie', 2)], { notStartedExternalIds: ['ana', 'ben', 'cara'] }));

      expect(answer).toEqual({
        category: 'GOLF',
        scores: { category: 'GOLF', externalEventId: 'open', rounds: [round('scottie', 1), round('scottie', 2)] },
        unread: { golferExternalIds: ['rory'], unnamed: false, notStartedExternalIds: ['ana', 'ben', 'cara'] },
        // Scottie, and the three read with no round yet.
        usedRows: 4,
        failedRows: [expect.objectContaining({ ...unreadable(SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, 'rory', ''), error: expect.stringMatching(/^strokes: /) as unknown })],
      });
    });

    it('counts the golfers the provider\'s read already set aside, and says when one of them names no golfer', () => {
      const noName: FailedSyncRow = { ...unreadable(SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, 'x', 'no player'), externalId: undefined };
      const byName = unreadable(SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, 'tiger', 'position "MDF"');

      const answer = usable(golf([round('scottie', 1)], { failedRows: [byName, noName] }));

      expect(answer).toMatchObject({ usedRows: 1, unread: { golferExternalIds: ['tiger'], unnamed: true, notStartedExternalIds: [] }, failedRows: [byName, noName] });
    });
  });

  describe('a batch of games', () => {
    const game = (providerGameId: string, homeScore: number | null): GameScoreUpdate => ({ providerGameId, homeTeamExternalId: 'kc', awayTeamExternalId: 'buf', homeScore, awayScore: 20, state: ProviderGameState.FINAL });

    it('sets aside the game that does not read under its own id, and keeps the others', () => {
      const answer = usable({ category: 'GAME', unreadGames: [], games: [game('g1', 27), game('g2', -4)] });

      expect(answer).toMatchObject({
        scores: { games: [expect.objectContaining({ providerGameId: 'g1' })] },
        unread: { games: [{ failedRow: expect.objectContaining({ externalId: 'g2' }) as unknown, teams: { homeExternalId: 'kc', awayExternalId: 'buf' } }] },
        usedRows: 1,
        failedRows: [{ ...unreadable(SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, 'g2', ''), error: expect.stringMatching(/^homeScore: /) as unknown }],
      });
    });

    it('sets aside a game that names no id beside the games the provider\'s read already could not read, keeping the others', () => {
      const unread = unreadGameOf('g9', ['kc', 'den']);

      const answer = usable({ category: 'GAME', unreadGames: [unread], games: [game('g1', 27), game('', 10)] });

      expect(answer).toMatchObject({ scores: { games: [{ providerGameId: 'g1' }] }, usedRows: 1, unread: { games: [unread, { teams: { homeExternalId: 'kc', awayExternalId: 'buf' } }] } });
      expect(answer.failedRows.map((row) => row.externalId)).toEqual(['g9', undefined]);
    });
  });

  describe('a batch of race sessions', () => {
    const session = (providerSessionId: string, startsAt: string, position: number): RaceSessionUpdate => ({ providerSessionId, sessionType: 'Race', startsAt, isOfficial: true, runners: [{ participantExternalId: '31', status: GameSideStatus.FINISHED, position }] });

    it('sets aside the session with a runner that does not read, keeping where it falls among the event\'s sessions', () => {
      const answer = usable({ category: 'RACE', externalEventId: 'monaco', sessions: [session('s1', '2027-05-29T13:00:00.000Z', 0), session('s2', '2027-05-30T13:00:00.000Z', 1)] });

      expect(answer).toMatchObject({
        scores: { sessions: [expect.objectContaining({ providerSessionId: 's2' })] },
        unread: { sessions: [{ providerSessionId: 's1', sessionType: 'Race', startsAt: '2027-05-29T13:00:00.000Z' }] },
        usedRows: 1,
        failedRows: [{ ...unreadable(SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, 's1', ''), error: expect.stringMatching(/^runners\.0\.position: /) as unknown }],
      });
    });

    it('refuses the whole batch for a session with no start that reads, since the event\'s other sessions could not be numbered', () => {
      expect(() => usable({ category: 'RACE', externalEventId: 'monaco', sessions: [session('s1', 'soon', 1), session('s2', '2027-05-30T13:00:00.000Z', 1)] })).toThrow(LiveScoreValidationError);
    });
  });

  it('refuses a batch whose own parts do not read, since that says nothing of any row', () => {
    expect(() => usable({ category: 'RACE', externalEventId: '', sessions: [] })).toThrow(LiveScoreValidationError);
  });
});
