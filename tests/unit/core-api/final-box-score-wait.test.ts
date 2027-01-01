import type { BoxScoreWaitSettings, FinalBoxScoreAwaitedGame } from '@poolmaster/shared/db';
import { JobSchedule, JobStartedAs, BackgroundJobType, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncKind, type ProviderSyncFindingRaise, ProviderSyncStart } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { FinalBoxScoreWait } from '../../../packages/core-api/src/modules/ingestion/stats/final-box-score-wait';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { TEST_BOX_SCORE_WAIT } from '../../support/system-config';

/**
 * A contest picking players waits on its Games' final box scores (#2670): it asks for a read of
 * each waiting event, tells a root admin of a Game past its provider league's wait, and once
 * nothing waits resolves its slots' findings.
 */

const NOW = new Date('2026-12-06T22:00:00.000Z');
const MINUTE_MS = 60 * 1000;
const LEAGUE = '00000000-0000-4000-8000-000000000001';
const EVENT_1 = '00000000-0000-4000-8000-000000000011';
const EVENT_2 = '00000000-0000-4000-8000-000000000012';
const GAME_1 = '00000000-0000-4000-8000-000000000021';
const GAME_2 = '00000000-0000-4000-8000-000000000022';
const GAME_3 = '00000000-0000-4000-8000-000000000023';

/** A waiting Game as the tests state it: with its league's box score provider and that provider's id for it. */
type WaitingGame = Omit<FinalBoxScoreAwaitedGame, 'providerIds'> & { provider: (BoxScoreWaitSettings & { providerGameId: string | null }) | null };

/** The Game as the events owner answers it, with another provider's id for it first. */
function stored({ provider, ...game }: WaitingGame): FinalBoxScoreAwaitedGame {
  const own = provider === null || provider.providerGameId === null ? [] : [{ sportLeagueProviderMappingId: mappingIdOf(provider), externalId: provider.providerGameId }];
  return { ...game, providerIds: [{ sportLeagueProviderMappingId: 'mapping-other', externalId: 'other-id' }, ...own] };
}

function awaited(id: string, overrides: Partial<WaitingGame> = {}): WaitingGame {
  return {
    sportEventRoundMatchGameId: id,
    sportEventId: EVENT_1,
    sportLeagueId: LEAGUE,
    seasonSlotId: 'slot-super-bowl',
    completedAt: new Date(NOW.getTime() - 5 * MINUTE_MS),
    provider: { providerId: 'provider-bdl', providerCode: ProviderCode.BALLDONTLIE, waitMinutes: 120, syncStart: ProviderSyncStart.SCHEDULED, providerGameId: `feed-${id.slice(-1)}` },
    ...overrides,
  };
}

/** The provider mapping each league's box score sync reads, by its provider. */
const mappingIdOf = (provider: NonNullable<WaitingGame['provider']>) => `mapping-${provider.providerId}`;

function harness(games: WaitingGame[]) {
  const providerOf = new Map(games.flatMap((game) => (game.provider === null ? [] : [[game.sportLeagueId, game.provider] as const])));
  const mappingsAsked: Array<{ sportLeagueIds: readonly string[]; syncKind: ProviderSyncKind }> = [];
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: Array<{ kind: ProviderSyncFindingKind; seasonSlotIds: readonly string[] }> = [];
  const asked: Array<readonly string[]> = [];
  // Settling waits on box scores in the settlement jobs (#3414).
  const wait = calledVia(new FinalBoxScoreWait({
    stats: { findFinalBoxScoreAwaitedGames: async (seasonSlotIds) => { asked.push(seasonSlotIds); return games.map(stored); } },
    sportLeagues: {
      findMappingsSyncing: async (sportLeagueIds, syncKind) => {
        mappingsAsked.push({ sportLeagueIds, syncKind });
        return new Map([...providerOf].map(([sportLeagueId, provider]) => [sportLeagueId, { id: mappingIdOf(provider), providerLeagueId: `league-of-${provider.providerId}` }]));
      },
    },
    providers: {
      findBoxScoreWaits: async (providerLeagueIds) => new Map([...providerOf.values()].filter((provider) => providerLeagueIds.includes(`league-of-${provider.providerId}`))
        .map(({ providerGameId: _game, ...wait }) => [`league-of-${wait.providerId}`, wait])),
    },
    jobs: scheduleDoorOf(queue, JobSchedule.FINAL_BOX_SCORE_WAIT),
    findings: {
      raise: async (raises) => { raised.push(...raises); },
      resolveOfSeasonSlots: async (input) => { resolved.push(input); return 0; },
    },
    tuning: TEST_BOX_SCORE_WAIT,
    now: () => NOW,
  }), viaJobHandler);
  return { wait, raised, resolved, asked, mappingsAsked };
}

describe('FinalBoxScoreWait', () => {
  it('waits on nothing when every final Game of the slots has its final box score, and resolves the slots\' findings', async () => {
    const { wait, resolved, asked, mappingsAsked } = harness([]);

    await expect(wait.waitingOn(['slot-a', 'slot-b'])).resolves.toBeNull();

    expect(asked).toEqual([['slot-a', 'slot-b']]);
    expect(mappingsAsked).toEqual([]);
    expect(resolved).toEqual([{ kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, seasonSlotIds: ['slot-a', 'slot-b'] }]);
  });

  it('answers one box score read per event of its waiting Games and looks again in two minutes, telling no root admin while within the wait', async () => {
    const { wait, raised, resolved, mappingsAsked } = harness([
      awaited(GAME_1),
      awaited(GAME_2),
      awaited(GAME_3, { sportEventId: EVENT_2 }),
    ]);

    await expect(wait.waitingOn(['slot-super-bowl'])).resolves.toEqual({
      games: 3,
      recheckAt: new Date(NOW.getTime() + 2 * MINUTE_MS),
      readJobs: [
        expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_BOX_SCORES, payload: { sportLeagueId: LEAGUE, sportEventId: EVENT_1, sportEventRoundMatchGameIds: [GAME_1, GAME_2] } }),
        expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_BOX_SCORES, payload: { sportLeagueId: LEAGUE, sportEventId: EVENT_2, sportEventRoundMatchGameIds: [GAME_3] } }),
      ],
    });

    // One call, for the league the Games share.
    expect(mappingsAsked).toEqual([{ sportLeagueIds: [LEAGUE], syncKind: ProviderSyncKind.BOX_SCORES }]);
    expect(raised).toEqual([]);
    expect(resolved).toEqual([]);
  });

  it('raises one FINAL_BOX_SCORE_MISSING error per Game past its provider league\'s wait, keeps asking for the read, and looks again every half hour', async () => {
    const overdue = awaited(GAME_1, { completedAt: new Date(NOW.getTime() - 120 * MINUTE_MS) });
    const { wait, raised } = harness([overdue, awaited(GAME_2)]);

    await expect(wait.waitingOn(['slot-super-bowl'])).resolves.toEqual({ games: 2, recheckAt: new Date(NOW.getTime() + 30 * MINUTE_MS), readJobs: [expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_BOX_SCORES })] });

    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: LEAGUE,
      sportEventId: EVENT_1,
      seasonSlotId: 'slot-super-bowl',
      providerId: 'provider-bdl',
      providerValue: 'feed-1',
      providerValueName: null,
    }]);
  });

  it('asks for no box score read of a Game whose provider\'s syncs start on load, and still tells a root admin once it is past its wait, so they load its document', async () => {
    const onLoad = (id: string, completedAt: Date) => awaited(id, { completedAt, provider: { providerId: 'provider-pm', providerCode: ProviderCode.POOLMASTER, waitMinutes: 120, syncStart: ProviderSyncStart.ON_LOAD, providerGameId: null } });
    const { wait, raised } = harness([onLoad(GAME_1, new Date(NOW.getTime() - 120 * MINUTE_MS)), onLoad(GAME_2, new Date(NOW.getTime() - 5 * MINUTE_MS))]);

    await expect(wait.waitingOn(['slot-super-bowl'])).resolves.toMatchObject({ games: 2, readJobs: [] });

    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, sportEventId: EVENT_1, providerId: 'provider-pm' })]);
  });

  it('tells a root admin at once of a Game no provider reads, asking for no read of it', async () => {
    const { wait, raised } = harness([awaited(GAME_1, { provider: null })]);

    await expect(wait.waitingOn(['slot-super-bowl'])).resolves.toMatchObject({ games: 1, readJobs: [] });

    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.FINAL_BOX_SCORE_MISSING, providerId: null, providerValue: null })]);
  });
});
