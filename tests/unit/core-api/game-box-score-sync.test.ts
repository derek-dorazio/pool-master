import { readingThenWriting } from '../../support/fetch-then-write';
import type { GamePlayerStatRepository, StatGame, StoredGamePlayerStatRow } from '@poolmaster/shared/db';
import { ProviderCode, SyncRowFailureReason, CodedError, ParticipantType, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SportStat, SyncWriteDisposition, SyncWriteSubject, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import type { ProviderPlayerGameStats } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { GameBoxScoreSync } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import { eventsReadBy } from '../../support/event-read-id';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { syncedBy } from '../../support/selected-mapping';
import { NO_STANDING_OVERRIDES } from '../../support/standing-overrides';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import type { WholeSportLeague } from '../../support/sport-league-reads';
import type { FeedRows } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { allRead } from '../../support/feed-rows';

/**
 * A league's box score read (#2026): a league must be on a provider plan with player stats, or it
 * reads nothing and raises one PROVIDER_PLAN_HAS_NO_STATS error, which a read that succeeds
 * resolves; otherwise its Games' provider ids are read and written.
 */

const GAME: StatGame = {
  sportEventRoundMatchGameId: 'game-1',
  sportEventRoundMatchId: 'match-1',
  sportEventId: 'event-1',
  sportLeagueId: 'league-nfl',
  sportLeagueSeasonId: 'season-2026',
  providerGameId: '7001',
  seasonSlotId: 'slot-week-1',
  completedAt: null,
  finalBoxScoreRead: false,
  sides: [{ sportEventRoundMatchSideId: 'side-1', participantId: 'team-chiefs' }, { sportEventRoundMatchSideId: 'side-2', participantId: 'team-bills' }],
};

function harness(options: { hasPlayerStats?: boolean; source?: (sportLeagueId: string, ids: readonly string[]) => Promise<FeedRows<ProviderPlayerGameStats>>; league?: WholeSportLeague | null; years?: typeof OPEN_CHAMPIONSHIP_YEARS } = {}) {
  const league = options.league === undefined
    ? buildSportLeague({ id: 'league-nfl', syncProviders: syncedBy(buildProviderMapping({ providerLeagueCode: 'nfl', providerHasPlayerStats: options.hasPlayerStats ?? true })) })
    : options.league;
  const asked: Array<readonly string[]> = [];
  const raised: Array<Omit<ProviderSyncFindingRaise, 'providerId'>> = [];
  const resolved: ProviderSyncFindingKind[] = [];
  let rows: StoredGamePlayerStatRow[] = [];
  const stats: GamePlayerStatRepository = {
    findFinalBoxScoreAwaitedGames: () => Promise.resolve([]),
    findLatestFinalBoxScoreAt: () => Promise.resolve(null),
    findStatGames: () => Promise.resolve([GAME, { ...GAME, sportEventRoundMatchGameId: 'game-unmapped', providerGameId: null }]),
    findProviderGameIds: () => Promise.resolve(GAME.providerGameId === null ? [] : [GAME.providerGameId]),
    findGameStats: () => Promise.resolve(rows),
    findGamesToScore: () => Promise.reject(new Error('The sync leaves scoring to the scorer')),
    markFinalBoxScores: () => Promise.reject(new Error('The sync leaves scoring to the scorer')),
    sumStats: () => Promise.reject(new Error('The sync sums no stat')),
    findPlayerLine: () => Promise.reject(new Error('The feed sync reads whole Games')),
    findStats: () => Promise.reject(new Error('The feed sync reads whole Games')),
    findPlayerSides: () => Promise.reject(new Error('The feed sync reads whole Games')),
    replaceGameStats: (input) => { rows = input.rows.map((row, index) => ({ ...row, id: `stat-row-${String(index)}` })); return Promise.resolve(); },
    emptyStatValue: () => Promise.reject(new Error('The feed sync empties no stat')),
  };
  const sync = readingThenWriting(new GameBoxScoreSync({
    years: options.years ?? OPEN_CHAMPIONSHIP_YEARS,
    now: () => new Date(),
    sportLeagues: { findSyncProvidersOf: () => Promise.resolve(league) },
    sportEvents: eventsReadBy('2026'),
    // The scoring a change runs is the writer's own test's subject.
    scores: { scoreGames: (input) => Promise.resolve({ gamesScored: input.sportEventRoundMatchGameIds.length, rowsWritten: 0 }) },
    unitOfWork: passThroughUnitOfWork,
    ...UNCONTENDED_EVENT_ROWS,
    boxScoreSource: {
      listBoxScores: (sportLeagueId, _eventReadId, ids) => {
        asked.push(ids);
        return options.source?.(sportLeagueId, ids) ?? Promise.resolve(allRead([{ providerGameId: '7001', playerExternalId: '33', playerName: 'Patrick Mahomes', teamExternalId: '12', stats: [{ stat: SportStat.PASSING_YARDS, value: 291 }] }]));
      },
    },
    stats,
    playerPickContests: { findSettledSlotIds: () => Promise.resolve(new Set()) },
    mappings: { findOfKindInLeague: ({ participantType }) => Promise.resolve(new Map([participantType === ParticipantType.TEAM ? ['12', 'team-chiefs'] : ['33', 'mahomes']])) },
    findings: {
      raise: (raises) => { raised.push(...raises); return Promise.resolve(); },
      raiseOfProvider: (provider, raises) => { raised.push(...raises.map((raise) => ({ ...raise, providerId: provider.id }))); return Promise.resolve(); },
      raiseUnmappedParticipants: () => Promise.resolve(),
      resolveOfLeagueOfProvider: (_source, input) => { resolved.push(input.kind); return Promise.resolve(1); },
      resolveMovedSubjectsOfProvider: () => Promise.resolve(0),
      resolveOfEventValuesOfProvider: () => Promise.resolve(0),
      raiseOverrideFlags: () => Promise.resolve(),
      resolveOfClosedOverrides: () => Promise.resolve(0),
    },
    overrides: NO_STANDING_OVERRIDES,
  }));
  return { sync, asked, raised, resolved, rows: () => rows };
}

/** Raised under the mapping's Provider row, as the sync read it (#3406). */
const PLAN_HAS_NO_STATS: ProviderSyncFindingRaise = {
  providerId: 'provider-bdl',
  kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS,
  severity: ProviderSyncFindingSeverity.ERROR,
  sportLeagueId: 'league-nfl',
  sportEventId: null,
  providerValue: null,
  providerValueName: null,
};

describe('GameBoxScoreSync', () => {
  it('reads the box scores of the Games its provider has ids for, writes them, and resolves the stats-plan finding', async () => {
    const { sync, asked, resolved, rows } = harness();

    const result = await sync.syncGames('league-nfl', 'event-1', ['game-1', 'game-unmapped']);

    expect(result).toMatchObject({ planHasStats: true, gamesRead: 1, playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0, writeDiagnostics: { summary: { total: 1, unchanged: 0, created: 1, updated: 0, deleted: 0 } } });
    expect(asked).toEqual([['7001']]);
    expect(rows().map((row) => `${row.participantId}:${row.sportEventRoundMatchSideId}:${row.stat}=${String(row.value)}`)).toEqual(['mahomes:side-1:PASSING_YARDS=291']);
    expect(resolved).toEqual([ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS]);
  });

  it('counts a Game whose box score could not be read as a FAILED row, never as a Game read or one with no stats (#4494)', async () => {
    const failed = { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: 'a line names no player', providerCode: ProviderCode.BALLDONTLIE, externalId: '7001' };
    const { sync, rows } = harness({ source: () => Promise.resolve({ rows: [], failedRows: [failed] }) });

    const result = await sync.syncGames('league-nfl', 'event-1', ['game-1']);

    expect(result).toMatchObject({ usedRows: 0, gamesRead: 0, writeDiagnostics: { rows: [failed] } });
    expect(rows()).toEqual([]);
  });

  it('writes no stat of an event whose championship year has begun to close, naming each Game the provider sent lines for in a YEAR_CLOSED row (#4017)', async () => {
    const { sync, rows } = harness({ years: FROZEN_CHAMPIONSHIP_YEARS });

    const result = await sync.syncGames('league-nfl', 'event-1', ['game-1']);

    expect(rows()).toEqual([]);
    expect(result).toMatchObject({ planHasStats: true, gamesRead: 1, gamesChangedAfterSettlement: 0, writeDiagnostics: {
      summary: { total: 1, unchanged: 1 },
      rows: [{ entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.YEAR_CLOSED, externalId: '7001' }],
    } });
  });

  it('reads nothing and raises the stats-plan error when the league\'s provider plan has no player stats', async () => {
    const { sync, asked, raised, rows } = harness({ hasPlayerStats: false });

    await expect(sync.syncGames('league-nfl', 'event-1', ['game-1'])).resolves.toEqual({ planHasStats: false });

    expect(asked).toEqual([]);
    expect(rows()).toEqual([]);
    expect(raised).toEqual([PLAN_HAS_NO_STATS]);
  });

  it('writes nothing and raises the stats-plan error when the provider refuses the league\'s stats reads', async () => {
    const { sync, raised, resolved, rows } = harness({ source: () => Promise.reject(new CodedError('PROVIDER_LEAGUE_REFUSED', 'refused')) });

    await expect(sync.syncGames('league-nfl', 'event-1', ['game-1'])).resolves.toEqual({ planHasStats: false });

    expect(rows()).toEqual([]);
    expect(raised).toEqual([PLAN_HAS_NO_STATS]);
    expect(resolved).toEqual([]);
  });

  it('lets any other read failure through for the caller to retry', async () => {
    const { sync, raised } = harness({ source: () => Promise.reject(new Error('socket hang up')) });

    await expect(sync.syncGames('league-nfl', 'event-1', ['game-1'])).rejects.toThrow('socket hang up');
    expect(raised).toEqual([]);
  });

  it('refuses a league that does not exist or that no provider syncs', async () => {
    await expect(harness({ league: null }).sync.syncGames('league-nfl', 'event-1', [])).rejects.toThrow('was not found');
    await expect(harness({ league: buildSportLeague({ syncProviders: []}) }).sync.syncGames('league-nfl', 'event-1', [])).rejects.toThrow('No provider syncs');
  });
});
