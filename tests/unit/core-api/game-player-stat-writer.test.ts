import type { GamePlayerStatRepository, GamePlayerStatRow, StatGame, StatPlayer } from '../../../packages/shared/db';
import { ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SportStat, SyncWriteDisposition, SyncWriteSubject, type ProviderSyncFindingRaise } from '../../../packages/shared/domain';
import { syncChangedRows, type SyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';

/** The Games a write created or rewrote the stat rows of: its changed rows (#3283). */
const written = (counts: { writeDiagnostics: SyncWriteDiagnostics }) => syncChangedRows(counts.writeDiagnostics);
import { GamePlayerStatWriter } from '../../../packages/core-api/src/modules/ingestion/stats/game-player-stat-writer';
import type { ProviderPlayerGameStats } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { ScoreGamesInput } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';
import type { UnmappedFeedParticipant } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';

/**
 * The box score writer (#2026, #2340): each line goes on its player's own side; else the side their
 * stored rows in the Game are on; else, first time, the side of the team the feed's line names, the
 * same rule in every sport. A first line on no side of the Game is refused with a finding; only the
 * players whose lines place are rewritten, and only Games whose rows changed, whose players are
 * scored in the same unit of work (#3118).
 */

const SEASON = 'season-2026';
const CHIEFS = 'team-chiefs';
const BILLS = 'team-bills';
const RAVENS = 'team-ravens';
const JETS = 'team-jets';
/** When a test's read began. */
const READ_STARTED_AT = new Date('2026-12-06T21:00:00Z');

/** The feed's team ids, and the team each is mapped to. */
const TEAM_FEED_IDS = new Map([['12', CHIEFS], ['4', BILLS], ['3', RAVENS], ['20', JETS]]);
/** The team the feed names on each player's line unless a test says otherwise. */
const LINE_TEAM: Readonly<Record<string, string | null>> = { 33: '12', 17: '4', 8: '3', 99: null, 2: null, 404: null };

function headToHeadGame(id: string, providerGameId: string | null, home = CHIEFS, away = BILLS, coveredBySettledPlayerPickContest = false): StatGame {
  return {
    coveredBySettledPlayerPickContest,
    completedAt: null,
    finalBoxScoreRead: false,
    sportEventRoundMatchGameId: id,
    sportEventRoundMatchId: `match-${id}`,
    sportEventId: 'event-week-12',
    sportLeagueId: 'league-nfl',
    sportLeagueSeasonId: SEASON,
    providerGameId,
    seasonSlotId: 'slot-week-12',
    sides: [
      { sportEventRoundMatchSideId: `side-1-${id}`, participantId: home },
      { sportEventRoundMatchSideId: `side-2-${id}`, participantId: away },
    ],
  };
}

const line = (
  providerGameId: string,
  playerExternalId: string,
  stats: ProviderPlayerGameStats['stats'],
  playerName: string | null = null,
  teamExternalId: string | null = LINE_TEAM[playerExternalId] ?? null,
): ProviderPlayerGameStats => ({ providerGameId, playerExternalId, playerName, teamExternalId, stats });

/** The writer's port over arrays, counting its reads and writes. */
class InMemoryStats implements GamePlayerStatRepository {
  rows: GamePlayerStatRow[] = [];
  readonly calls: string[] = [];
  constructor(private readonly players: ReadonlyMap<string, StatPlayer>) {}

  findStatGames(): Promise<StatGame[]> {
    throw new Error('The writer is handed its Games');
  }

  findFinalBoxScoreAwaitedGames(): Promise<never> {
    throw new Error('The writer never asks which Games await a final box score');
  }

  findLatestFinalBoxScoreAt(): Promise<never> {
    throw new Error('The writer never asks when a final box score was scored');
  }

  findLeagueParticipantIds(): Promise<Set<string>> {
    throw new Error('The test box score service checks the league, not the writer');
  }

  findStatPlayers(input: { playerExternalIds: readonly string[] }): Promise<Map<string, StatPlayer>> {
    this.calls.push('findStatPlayers');
    return Promise.resolve(new Map(input.playerExternalIds.flatMap((id) => {
      const player = this.players.get(id);
      return player === undefined ? [] : [[id, player] as const];
    })));
  }

  findStatTeams(input: { teamExternalIds: readonly string[] }): Promise<Map<string, string>> {
    this.calls.push('findStatTeams');
    return Promise.resolve(new Map(input.teamExternalIds.flatMap((id) => {
      const team = TEAM_FEED_IDS.get(id);
      return team === undefined ? [] : [[id, team] as const];
    })));
  }

  findGameStats(gameIds: readonly string[]): Promise<GamePlayerStatRow[]> {
    this.calls.push('findGameStats');
    return Promise.resolve(this.rows.filter((row) => gameIds.includes(row.sportEventRoundMatchGameId)));
  }

  /** Whether a unit of work is open: set by the harness's unit of work. */
  inUnit = false;
  /** Whether each stat write ran inside a unit of work. */
  readonly writesInUnit: boolean[] = [];

  replaceGameStats(input: { sportEventRoundMatchGameIds: readonly string[]; rows: readonly GamePlayerStatRow[] }): Promise<void> {
    this.calls.push(`replaceGameStats:${input.sportEventRoundMatchGameIds.join(',')}`);
    this.writesInUnit.push(this.inUnit);
    this.rows = [...this.rows.filter((row) => !input.sportEventRoundMatchGameIds.includes(row.sportEventRoundMatchGameId)), ...input.rows];
    return Promise.resolve();
  }
}

function harness() {
  const players = new Map<string, StatPlayer>([
    ['33', { participantId: 'mahomes' }],
    ['17', { participantId: 'allen' }],
    ['8', { participantId: 'lamar' }],
    ['99', { participantId: 'rookie' }],
    ['2', { participantId: 'mcilroy' }],
  ]);
  const stats = new InMemoryStats(players);
  const raised: Array<Omit<ProviderSyncFindingRaise, 'providerId'>> = [];
  const moved: Array<{ kind: string; sportLeagueId: string; subjects: ReadonlyArray<{ sportEventId: string; providerValue: string; participantId: string | null }> }> = [];
  const unmapped: UnmappedFeedParticipant[] = [];
  const closed: Array<{ kind: string; sportLeagueId: string; sportEventId: string; providerValues: readonly string[] }> = [];
  /** Each scoring the writer asked for, and whether it ran in the unit of work its stat write did. */
  const scored: Array<ScoreGamesInput & { inUnit: boolean }> = [];
  const units: string[] = [];
  const writer = new GamePlayerStatWriter({
    stats,
    scores: {
      scoreGames: (input) => {
        scored.push({ ...input, inUnit: stats.inUnit });
        return Promise.resolve({ gamesScored: input.sportEventRoundMatchGameIds.length, rowsWritten: 0 });
      },
    },
    unitOfWork: {
      run: async (work) => {
        units.push('run');
        stats.inUnit = true;
        try {
          return await work();
        } finally {
          stats.inUnit = false;
        }
      },
      runApart: () => Promise.reject(new Error('The writer never commits apart')),
      runOrUndo: () => Promise.reject(new Error('The writer undoes no step on its own')),
    },
    findings: {
      raise: (raises) => { raised.push(...raises); return Promise.resolve(); },
      raiseOfProvider: (_source, raises) => { raised.push(...raises); return Promise.resolve(); },
      raiseUnmappedParticipants: (input) => { unmapped.push(...input.participants); return Promise.resolve(); },
      resolveMovedSubjectsOfProvider: (_source, input) => { moved.push(input); return Promise.resolve(0); },
      resolveOfEventValuesOfProvider: (_source, input) => { closed.push(input); return Promise.resolve(0); },
    },
  });
  const write = (games: StatGame[], lines: ProviderPlayerGameStats[], readStartedAt = READ_STARTED_AT) => writer.write({ sportLeagueId: 'league-nfl', providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, games, lines, readStartedAt });
  return { stats, players, raised, unmapped, moved, closed, write, scored, units };
}

describe('GamePlayerStatWriter', () => {
  const week = [headToHeadGame('game-1', '7001'), headToHeadGame('game-2', '7002', RAVENS, 'team-steelers')];
  const box = [
    line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }]),
    line('7001', '17', [{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 1 }]),
    line('7002', '8', [{ stat: SportStat.RUSHING_YARDS, value: 120 }]),
  ];

  it('writes every line onto its Game in a fixed three calls, however many Games and players', async () => {
    const { stats, write } = harness();

    const counts = await write(week, box);

    expect(counts).toMatchObject({ gamesRead: 2, playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0 });
    // One change row per Game whose stat rows it wrote (#3283).
    expect(counts.writeDiagnostics.rows.map((row) => [row.entityType, row.internalId, row.externalId, row.disposition, row.after])).toEqual([
      [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, 'game-1', '7001', SyncWriteDisposition.CREATED, { statRows: 3 }],
      [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, 'game-2', '7002', SyncWriteDisposition.CREATED, { statRows: 1 }],
    ]);
    expect(stats.rows.map((row) => `${row.sportEventRoundMatchGameId}:${row.participantId}:${row.stat}=${String(row.value)}`)).toEqual([
      'game-1:mahomes:PASSING_TOUCHDOWNS=3', 'game-1:mahomes:PASSING_YARDS=291', 'game-1:allen:RUSHING_TOUCHDOWNS=1', 'game-2:lamar:RUSHING_YARDS=120',
    ]);
    expect(stats.calls).toEqual(['findStatPlayers', 'findStatTeams', 'findGameStats', 'replaceGameStats:game-1,game-2']);
  });

  it('scores the players of the Games whose rows changed, once for all of them, in the unit of work that writes the rows', async () => {
    const { stats, write, scored, units } = harness();

    await write(week, box);

    expect(scored).toEqual([{ sportLeagueId: 'league-nfl', sportEventRoundMatchGameIds: ['game-1', 'game-2'], finalBoxScoreGameIds: [], inUnit: true }]);
    expect(stats.writesInUnit).toEqual([true]);
    expect(units).toEqual(['run']);
  });

  it('scores nothing when the feed sends the same box score again', async () => {
    const { write, scored } = harness();
    await write(week, box);
    scored.length = 0;

    await write(week, box);

    expect(scored).toEqual([]);
  });

  it('rewrites only the Game whose box score changed, and none when the feed says the same again', async () => {
    const { stats, write } = harness();
    await write(week, box);
    stats.calls.length = 0;

    await write(week, box);
    expect(stats.calls).toEqual(['findStatPlayers', 'findStatTeams', 'findGameStats', 'replaceGameStats:']);

    const corrected = await write(week, [box[0], box[1], line('7002', '8', [{ stat: SportStat.RUSHING_YARDS, value: 121 }])]);
    expect(written(corrected)).toBe(1);
    expect(stats.rows.find((row) => row.participantId === 'lamar')?.value).toBe(121);
  });

  it('drops a stat the feed no longer sends for a player whose line it sends again', async () => {
    const { stats, write } = harness();
    await write(week, box);

    await write(week, [line('7001', '33', [{ stat: SportStat.PASSING_YARDS, value: 291 }]), box[1]]);

    expect(stats.rows.filter((row) => row.sportEventRoundMatchGameId === 'game-1').map((row) => row.stat)).toEqual([SportStat.PASSING_YARDS, SportStat.RUSHING_TOUCHDOWNS]);
    expect(stats.rows.filter((row) => row.sportEventRoundMatchGameId === 'game-2')).toHaveLength(1);
  });

  it('places a player\'s first line on the side of the team the feed\'s line names', async () => {
    const { stats, write } = harness();

    await write([week[0]], [box[0], box[1]]);

    expect(stats.rows.map((row) => `${row.participantId}:${row.sportEventRoundMatchSideId}`)).toEqual(['mahomes:side-1-game-1', 'mahomes:side-1-game-1', 'allen:side-2-game-1']);
  });

  it('refuses a first line whose team is not a side of the Game\'s Match, and one that names no team, raising a finding and writing nothing', async () => {
    const { stats, raised, write } = harness();

    const counts = await write([week[0]], [line('7001', '8', [{ stat: SportStat.RUSHING_YARDS, value: 80 }]), line('7001', '99', [{ stat: SportStat.RECEPTIONS, value: 1 }])]);

    expect(counts).toMatchObject({ playersNotInGame: 2 });
    expect(written(counts)).toBe(0);
    expect(stats.rows).toEqual([]);
    expect(raised.map((finding) => finding.providerValue)).toEqual(['8', '99']);
  });

  it('places a player who is a side of the Match themselves on their own side, as a golfer or a driver is, with no team needed', async () => {
    const { stats, write } = harness();
    const field: StatGame = { ...week[0], sides: [{ sportEventRoundMatchSideId: 'side-scheffler', participantId: 'scheffler' }, { sportEventRoundMatchSideId: 'side-mcilroy', participantId: 'mcilroy' }] };

    await write([field], [line('7001', '2', [{ stat: SportStat.POINTS, value: 1 }])]);

    expect(stats.rows.map((row) => row.sportEventRoundMatchSideId)).toEqual(['side-mcilroy']);
  });

  it('takes a stat the feed names twice for a player in one Game at its last word', async () => {
    const { stats, write } = harness();

    await write([week[0]], [line('7001', '33', [{ stat: SportStat.PASSING_YARDS, value: 280 }, { stat: SportStat.PASSING_YARDS, value: 291 }])]);

    expect(stats.rows.map((row) => row.value)).toEqual([291]);
  });

  it('refuses a player whose team plays neither side of the Game with one warning per event and player, and writes the rest', async () => {
    const { stats, raised, write } = harness();

    const counts = await write([week[0]], [box[0], line('7001', '8', [{ stat: SportStat.RUSHING_YARDS, value: 80 }], 'Lamar Jackson'), line('7001', '8', [{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 1 }], 'Lamar Jackson')]);

    expect(counts).toMatchObject({ playersNotInGame: 1 });
    expect(written(counts)).toBe(1);
    expect(stats.rows.map((row) => row.participantId)).toEqual(['mahomes', 'mahomes']);
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-nfl',
      sportEventId: 'event-week-12',
      providerValue: '8',
      providerValueName: 'Lamar Jackson',
      participantId: RAVENS,
    }]);
  });

  it('names the team the feed\'s line gave on a player-not-in-Game finding where that team is mapped, and no team where it is unmapped or the line names none, counting the unmapped ones, and closes each player\'s finding naming another team first', async () => {
    const { raised, moved, write } = harness();

    const counts = await write([week[0]], [
      line('7001', '8', [{ stat: SportStat.RUSHING_YARDS, value: 80 }]),
      line('7001', '2', [{ stat: SportStat.RECEPTIONS, value: 2 }], null, '77'),
      line('7001', '99', [{ stat: SportStat.RECEPTIONS, value: 1 }]),
    ]);

    expect(raised.map((finding) => [finding.providerValue, finding.participantId])).toEqual([['8', RAVENS], ['2', null], ['99', null]]);
    expect(counts).toMatchObject({ playersNotInGame: 3, playersNotInGameTeamUnmapped: 1 });
    expect(moved).toEqual([{
      kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME,
      sportLeagueId: 'league-nfl',
      subjects: raised.map((finding) => ({ sportEventId: finding.sportEventId, providerValue: finding.providerValue, participantId: finding.participantId })),
    }]);
  });

  it('closes the open player-not-in-Game findings of the players whose lines placed this time, one call per event, and none for a line still refused (#2621)', async () => {
    const { closed, write } = harness();

    await write(week, [...box, line('7001', '99', [{ stat: SportStat.RECEPTIONS, value: 1 }])]);

    expect(closed).toEqual([{ kind: ProviderSyncFindingKind.BOX_SCORE_PLAYER_NOT_IN_GAME, sportLeagueId: 'league-nfl', sportEventId: 'event-week-12', providerValues: ['33', '17', '8'] }]);
  });

  it('raises an unmapped participant for a feed id no player is mapped from, once, with one NOT_MATCHED change row naming the feed\'s player (#3283)', async () => {
    const { unmapped, write } = harness();

    const counts = await write([week[0]], [line('7001', '404', [{ stat: SportStat.RECEPTIONS, value: 2 }], 'New Guy'), line('7001', '404', [], 'New Guy')]);

    expect(counts).toMatchObject({ playersUnmapped: 1 });
    expect(written(counts)).toBe(0);
    expect(counts.writeDiagnostics.rows.filter((row) => row.disposition === SyncWriteDisposition.NOT_MATCHED)).toEqual([{
      id: 'box-score-player:404', entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.NOT_MATCHED,
      providerCode: ProviderCode.BALLDONTLIE, participantExternalId: '404', name: 'New Guy',
    }]);
    expect(unmapped).toEqual([{ externalId: '404', name: 'New Guy' }]);
  });

  it('keeps the rows of a Game the feed sent no line for, since an empty answer is no correction', async () => {
    const { stats, write } = harness();
    await write(week, box);

    await write(week, [box[2]]);

    expect(stats.rows.filter((row) => row.sportEventRoundMatchGameId === 'game-1')).toHaveLength(3);
  });

  it('still writes a changed box score of a Game a settled player-pick contest covers, raising one STATS_CHANGED_AFTER_SETTLEMENT warning for that Game, naming its Season slot', async () => {
    const { stats, raised, write } = harness();
    const settled = [headToHeadGame('game-1', '7001', CHIEFS, BILLS, true), week[1]];
    await write(settled, box);
    raised.length = 0;

    const counts = await write(settled, [line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }, { stat: SportStat.PASSING_YARDS, value: 291 }]), box[1], line('7002', '8', [{ stat: SportStat.RUSHING_YARDS, value: 121 }])]);

    expect(counts).toMatchObject({ gamesChangedAfterSettlement: 1 });
    expect(written(counts)).toBe(2);
    expect(stats.rows.find((row) => row.participantId === 'mahomes' && row.stat === SportStat.PASSING_TOUCHDOWNS)?.value).toBe(4);
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-nfl',
      sportEventId: 'event-week-12',
      seasonSlotId: 'slot-week-12',
      providerValue: '7001',
      providerValueName: null,
    }]);
  });

  it('raises nothing for a Game a settled player-pick contest covers when the feed sends its box score unchanged', async () => {
    const { raised, write } = harness();
    const settled = [headToHeadGame('game-1', '7001', CHIEFS, BILLS, true)];
    await write(settled, [box[0]]);
    raised.length = 0;

    const counts = await write(settled, [box[0]]);

    expect(counts).toMatchObject({ gamesChangedAfterSettlement: 0 });
    expect(written(counts)).toBe(0);
    expect(raised).toEqual([]);
  });

  it('places a first line by the team the feed names for that Game, not the team the player is on now', async () => {
    const { stats, write } = harness();

    // Allen has since moved to the Jets; the feed's line for the Bills game still names the Bills.
    await write([week[0]], [line('7001', '17', [{ stat: SportStat.RUSHING_YARDS, value: 40 }], null, '4')]);

    expect(stats.rows.map((row) => row.sportEventRoundMatchSideId)).toEqual(['side-2-game-1']);
  });

  it('updates only the values of a correction for a player traded after the Game, keeping the side their rows are on', async () => {
    const { stats, raised, write } = harness();
    await write([week[0]], [box[0], box[1]]);

    // The correction arrives after the trade: the line now names the Jets, who are not in the Game.
    const counts = await write([week[0]], [box[0], line('7001', '17', [{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 2 }, { stat: SportStat.RUSHING_YARDS, value: 55 }], null, '20')]);

    expect(counts).toMatchObject({ playersNotInGame: 0 });
    expect(written(counts)).toBe(1);
    expect(raised).toEqual([]);
    expect(stats.rows.filter((row) => row.participantId === 'allen').map((row) => `${row.stat}=${String(row.value)}@${row.sportEventRoundMatchSideId}`)).toEqual([
      'RUSHING_TOUCHDOWNS=2@side-2-game-1', 'RUSHING_YARDS=55@side-2-game-1',
    ]);
  });

  it('leaves the stored rows of a player whose line is refused on a later write, rewriting only the lines that place', async () => {
    const { stats, players, write } = harness();
    await write([week[0]], [box[0], box[1]]);
    // Allen's feed id no longer names a player of the league, so his next line is refused.
    players.delete('17');

    const counts = await write([week[0]], [line('7001', '33', [{ stat: SportStat.PASSING_YARDS, value: 300 }]), line('7001', '17', [{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 9 }])]);

    expect(counts).toMatchObject({ playersUnmapped: 1 });
    expect(written(counts)).toBe(1);
    expect(stats.rows.map((row) => `${row.participantId}:${row.stat}=${String(row.value)}`).sort()).toEqual(['allen:RUSHING_TOUCHDOWNS=1', 'mahomes:PASSING_YARDS=300']);
  });

  describe('a final box score (#2670)', () => {
    const FINAL_AT = new Date('2026-12-06T20:30:00Z');
    const finalGame = (id: string, providerGameId: string, overrides: Partial<StatGame> = {}): StatGame => ({ ...headToHeadGame(id, providerGameId), completedAt: FINAL_AT, ...overrides });

    it('scores a Game final before the read began, read for the first time since, and has it marked final, even when its box score did not change', async () => {
      const { stats, write, scored } = harness();
      await write([headToHeadGame('game-1', '7001')], box);
      scored.length = 0;

      await write([finalGame('game-1', '7001')], box);

      expect(scored).toEqual([{ sportLeagueId: 'league-nfl', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'], inUnit: true }]);
      expect(stats.writesInUnit).toEqual([true, true]);
    });

    it('scores a changed Game once and has it marked final', async () => {
      const { write, scored } = harness();

      await write([finalGame('game-1', '7001')], box);

      expect(scored).toEqual([{ sportLeagueId: 'league-nfl', sportEventRoundMatchGameIds: ['game-1'], finalBoxScoreGameIds: ['game-1'], inUnit: true }]);
    });

    it('does not mark final a Game whose read began before it went final, one already marked, or one the feed sent no line for', async () => {
      const { write, scored } = harness();
      await write([headToHeadGame('game-1', '7001'), headToHeadGame('game-2', '7002', RAVENS, 'team-steelers')], box);
      scored.length = 0;

      await write([
        finalGame('game-1', '7001', { completedAt: READ_STARTED_AT }),
        finalGame('game-2', '7002', { sportEventRoundMatchGameId: 'game-2', finalBoxScoreRead: true }),
        finalGame('game-3', '7003'),
      ], box);

      expect(scored).toEqual([]);
    });
  });

  it('ignores a line for a game it was not asked to write, and a Game with no provider id', async () => {
    const { stats, write } = harness();

    const counts = await write([headToHeadGame('game-1', null)], box);

    expect(counts).toMatchObject({ gamesRead: 0 });
    expect(written(counts)).toBe(0);
    expect(stats.calls).toEqual(['findStatPlayers', 'findStatTeams', 'findGameStats', 'replaceGameStats:']);
  });
});
