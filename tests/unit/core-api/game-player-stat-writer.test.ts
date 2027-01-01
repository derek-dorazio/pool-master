import type { GamePlayerStatRepository, GamePlayerStatRow, StatGame, StoredGamePlayerStatRow } from '../../../packages/shared/db';
import { AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, ParticipantType, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, SportStat, SyncWriteDisposition, SyncWriteSubject, type ProviderSyncFindingRaise, type StandingAdminOverride } from '../../../packages/shared/domain';
import { type AdminOverrideFlagRaise } from '../../../packages/core-api/src/modules/admin-overrides/decide-auto-write';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { syncChangedRows, type SyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';

/** The Games a write created or rewrote the stat rows of: its changed rows (#3283). */
const written = (counts: { writeDiagnostics: SyncWriteDiagnostics }) => syncChangedRows(counts.writeDiagnostics);
import { GamePlayerStatWriter } from '../../../packages/core-api/src/modules/ingestion/stats/game-player-stat-writer';
import type { ProviderPlayerGameStats } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { ScoreGamesInput } from '../../../packages/core-api/src/modules/player-scores/game-player-score-service';
import type { UnmappedFeedParticipant } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { AutoWriteFlag } from '@poolmaster/shared/domain';
import { writtenRowsOf } from '../../support/feed-rows';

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

/** The one Season slot a settled contest picking players covers. */
const SETTLED_SLOT = 'slot-settled';

function headToHeadGame(id: string, providerGameId: string | null, home = CHIEFS, away = BILLS, seasonSlotId = 'slot-week-12'): StatGame {
  return {
    completedAt: null,
    finalBoxScoreRead: false,
    sportEventRoundMatchGameId: id,
    sportEventRoundMatchId: `match-${id}`,
    sportEventId: 'event-week-12',
    sportLeagueId: 'league-nfl',
    sportLeagueSeasonId: SEASON,
    providerGameId,
    seasonSlotId,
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
  rows: StoredGamePlayerStatRow[] = [];
  /** The stat rows an override names, which a rewrite keeps in place, as their key refuses the delete (#3284). */
  readonly heldIds = new Set<string>();
  readonly calls: string[] = [];
  constructor(private readonly players: ReadonlyMap<string, string>) {}

  findProviderGameIds(): Promise<string[]> {
    throw new Error('The writer does not ask for provider ids.');
  }
  findStatGames(): Promise<StatGame[]> {
    throw new Error('The writer is handed its Games');
  }

  findGamesToScore(): Promise<never> {
    throw new Error('The writer leaves scoring to the scorer');
  }

  markFinalBoxScores(): Promise<never> {
    throw new Error('The writer leaves scoring to the scorer');
  }

  sumStats(): Promise<never> {
    throw new Error('The writer sums no stat');
  }

  findFinalBoxScoreAwaitedGames(): Promise<never> {
    throw new Error('The writer never asks which Games await a final box score');
  }

  findLatestFinalBoxScoreAt(): Promise<never> {
    throw new Error('The writer never asks when a final box score was scored');
  }

  /** Which participants a feed's ids name, as the mappings' owner answers them, counted with the port's own calls. */
  findOfKindInLeague(asked: { participantType: ParticipantType; externalIds: readonly string[] }): Promise<ReadonlyMap<string, string>> {
    this.calls.push(`findOfKindInLeague:${asked.participantType}`);
    const known = asked.participantType === ParticipantType.TEAM ? TEAM_FEED_IDS : this.players;
    return Promise.resolve(new Map(asked.externalIds.flatMap((id) => {
      const participantId = known.get(id);
      return participantId === undefined ? [] : [[id, participantId] as const];
    })));
  }

  findPlayerLine(gameId: string, participantId: string): Promise<StoredGamePlayerStatRow[]> {
    this.calls.push('findPlayerLine');
    return Promise.resolve(this.rows.filter((row) => row.sportEventRoundMatchGameId === gameId && row.participantId === participantId));
  }

  findPlayerSides(): Promise<never> {
    throw new Error('The writer never asks which side a player was on');
  }

  findStats(): Promise<never> {
    throw new Error('The writer rewrites whole Games or one player\'s line');
  }

  findGameStats(gameIds: readonly string[]): Promise<StoredGamePlayerStatRow[]> {
    this.calls.push('findGameStats');
    return Promise.resolve(this.rows.filter((row) => gameIds.includes(row.sportEventRoundMatchGameId)));
  }

  /** Whether a unit of work is open: set by the harness's unit of work. */
  inUnit = false;
  /** Whether each stat write ran inside a unit of work. */
  readonly writesInUnit: boolean[] = [];

  /** The override effects each write carried. */
  readonly effects: unknown[] = [];

  replaceGameStats(input: Parameters<GamePlayerStatRepository['replaceGameStats']>[0]): Promise<void> {
    this.calls.push(`replaceGameStats:${input.sportEventRoundMatchGameIds.join(',')}`);
    this.writesInUnit.push(this.inUnit);
    if (input.enterableFacts !== undefined) this.effects.push(...input.enterableFacts.overrideEffects);
    const named = (row: GamePlayerStatRow) => input.sportEventRoundMatchGameIds.includes(row.sportEventRoundMatchGameId);
    // A held row stays with its id, its value written in place; every other row of the Games named is replaced.
    const held = this.rows.filter((row) => named(row) && this.heldIds.has(row.id));
    const kept = this.rows.filter((row) => !named(row));
    const rewritten = input.rows.map((row) => {
      const stored = [...held, ...this.emptied].find((each) => statKey(each) === statKey(row));
      return { ...row, id: stored?.id ?? statKey(row) };
    });
    this.rows = [...kept, ...held.filter((row) => !rewritten.some((each) => each.id === row.id)), ...rewritten];
    return Promise.resolve();
  }

  /** The emptied rows (#3284): kept by id, and stating nothing, so no read answers them. */
  readonly emptied: StoredGamePlayerStatRow[] = [];

  emptyStatValue(input: { statRowId: string }): Promise<void> {
    this.calls.push(`emptyStatValue:${input.statRowId}`);
    this.emptied.push(...this.rows.filter((row) => row.id === input.statRowId));
    this.rows = this.rows.filter((row) => row.id !== input.statRowId);
    return Promise.resolve();
  }
}

/** A stat row's key, which the in-memory store also gives it as its id. */
function statKey(row: GamePlayerStatRow): string {
  return `${row.sportEventRoundMatchGameId}|${row.participantId}|${row.stat}`;
}

function harness() {
  const players = new Map([
    ['33', 'mahomes'],
    ['17', 'allen'],
    ['8', 'lamar'],
    ['99', 'rookie'],
    ['2', 'mcilroy'],
  ]);
  const stats = new InMemoryStats(players);
  /** The slots of the Games each write changed, asked of the contests' owner. */
  const settledAsked: string[][] = [];
  const raised: Array<Omit<ProviderSyncFindingRaise, 'providerId'>> = [];
  const moved: Array<{ kind: string; sportLeagueId: string; subjects: ReadonlyArray<{ sportEventId: string; providerValue: string; participantId: string | null }> }> = [];
  const unmapped: UnmappedFeedParticipant[] = [];
  const closed: Array<{ kind: string; sportLeagueId: string; sportEventId: string; providerValues: readonly string[] }> = [];
  /** Each scoring the writer asked for, and whether it ran in the unit of work its stat write did. */
  const scored: Array<ScoreGamesInput & { inUnit: boolean }> = [];
  const units: string[] = [];
  /** The event's standing stat overrides, as a test sets them (#3284). */
  const standing: StandingAdminOverride[] = [];
  const flags: AdminOverrideFlagRaise[] = [];
  const closedOverrideIds: string[] = [];
  const writer = new GamePlayerStatWriter({
    stats,
    mappings: stats,
    playerPickContests: {
      findSettledSlotIds: (seasonSlotIds) => {
        settledAsked.push([...seasonSlotIds]);
        return Promise.resolve(new Set(seasonSlotIds.filter((id) => id === SETTLED_SLOT)));
      },
    },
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
      raiseOverrideFlags: (input) => { flags.push(...input.flags); return Promise.resolve(); },
      resolveOfClosedOverrides: (ids) => { closedOverrideIds.push(...ids); return Promise.resolve(ids.length); },
    },
    overrides: { standingOverridesToWrite: () => { stats.calls.push('standingOverridesToWrite'); return Promise.resolve(standing); } },
  });
  const write = (games: StatGame[], lines: ProviderPlayerGameStats[], readStartedAt = READ_STARTED_AT) => writer.write({ sportLeagueId: 'league-nfl', providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, games, lines, readStartedAt });
  return { stats, players, settledAsked, raised, unmapped, moved, closed, write, scored, units, writer, standing, flags, closedOverrideIds };
}

describe('GamePlayerStatWriter', () => {
  const week = [headToHeadGame('game-1', '7001'), headToHeadGame('game-2', '7002', RAVENS, 'team-steelers')];
  const box = [
    line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 291 }]),
    line('7001', '17', [{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 1 }]),
    line('7002', '8', [{ stat: SportStat.RUSHING_YARDS, value: 120 }]),
  ];

  it('writes every line onto its Game in a fixed four calls (the event\'s standing stat overrides among them), however many Games and players', async () => {
    const { stats, write } = harness();

    const counts = await write(week, box);

    expect(counts).toMatchObject({ gamesRead: 2, playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0 });
    // One change row per Game whose stat rows it wrote (#3283).
    expect(writtenRowsOf(counts.writeDiagnostics).map((row) => [row.entityType, row.internalId, row.externalId, row.disposition, row.after])).toEqual([
      [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, 'game-1', '7001', SyncWriteDisposition.CREATED, { statRows: 3 }],
      [SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, 'game-2', '7002', SyncWriteDisposition.CREATED, { statRows: 1 }],
    ]);
    expect(stats.rows.map((row) => `${row.sportEventRoundMatchGameId}:${row.participantId}:${row.stat}=${String(row.value)}`)).toEqual([
      'game-1:mahomes:PASSING_TOUCHDOWNS=3', 'game-1:mahomes:PASSING_YARDS=291', 'game-1:allen:RUSHING_TOUCHDOWNS=1', 'game-2:lamar:RUSHING_YARDS=120',
    ]);
    expect(stats.calls).toEqual(['findOfKindInLeague:INDIVIDUAL', 'findOfKindInLeague:TEAM', 'standingOverridesToWrite', 'findGameStats', 'replaceGameStats:game-1,game-2']);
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
    expect(stats.calls).toEqual(['findOfKindInLeague:INDIVIDUAL', 'findOfKindInLeague:TEAM', 'standingOverridesToWrite', 'findGameStats', 'replaceGameStats:']);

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
      entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.NOT_MATCHED,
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
    const { stats, raised, write, settledAsked } = harness();
    const settled = [headToHeadGame('game-1', '7001', CHIEFS, BILLS, SETTLED_SLOT), week[1]];
    await write(settled, box);
    raised.length = 0;
    settledAsked.length = 0;

    const counts = await write(settled, [line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }, { stat: SportStat.PASSING_YARDS, value: 291 }]), box[1], line('7002', '8', [{ stat: SportStat.RUSHING_YARDS, value: 121 }])]);

    expect(counts).toMatchObject({ gamesChangedAfterSettlement: 1 });
    // One call for both changed Games.
    expect(settledAsked).toEqual([[SETTLED_SLOT, 'slot-week-12']]);
    expect(written(counts)).toBe(2);
    expect(stats.rows.find((row) => row.participantId === 'mahomes' && row.stat === SportStat.PASSING_TOUCHDOWNS)?.value).toBe(4);
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.STATS_CHANGED_AFTER_SETTLEMENT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: 'league-nfl',
      sportEventId: 'event-week-12',
      seasonSlotId: SETTLED_SLOT,
      providerValue: '7001',
      providerValueName: null,
    }]);
  });

  it('raises nothing for a Game a settled player-pick contest covers when the feed sends its box score unchanged', async () => {
    const { raised, write } = harness();
    const settled = [headToHeadGame('game-1', '7001', CHIEFS, BILLS, SETTLED_SLOT)];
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
    expect(stats.calls).toEqual(['findOfKindInLeague:INDIVIDUAL', 'findOfKindInLeague:TEAM', 'standingOverridesToWrite', 'findGameStats', 'replaceGameStats:']);
  });

  describe('a stat a root admin entered (#3284)', () => {
    const TDS = 'game-1|mahomes|PASSING_TOUCHDOWNS';
    /** The feed's first box score, then a root admin's 4 touchdowns over its 3, held by an override of the given kind. */
    async function corrected(kind: AdminOverrideKind = AdminOverrideKind.CORRECTION) {
      const run = harness();
      await run.write(week, box);
      const row = run.stats.rows.find((each) => each.id === TDS);
      if (row === undefined) throw new Error('The feed wrote no touchdowns');
      row.value = 4;
      run.stats.heldIds.add(TDS);
      run.standing.push(standingOverrideOn('game-1', { id: 'override-tds', kind, subjectId: TDS, ...factAt(AdminOverrideFact.GAME_PLAYER_STAT, { gameId: 'game-1', participantId: 'mahomes', stat: SportStat.PASSING_TOUCHDOWNS }) }));
      run.stats.effects.length = 0;
      return run;
    }
    const valuesOf = (stats: InMemoryStats) => stats.rows.filter((row) => row.participantId === 'mahomes').map((row) => `${row.stat}=${String(row.value)}`).sort();

    it('keeps the corrected touchdowns across a read that still sends the wrong count, while the player\'s yards follow the feed, and flags the disagreement', async () => {
      const { stats, write, flags } = await corrected();

      await write(week, [line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 3 }, { stat: SportStat.PASSING_YARDS, value: 305 }])]);

      expect(valuesOf(stats)).toEqual(['PASSING_TOUCHDOWNS=4', 'PASSING_YARDS=305']);
      expect(flags).toEqual([{ overrideId: 'override-tds', flag: AutoWriteFlag.FEED_DISAGREES }]);
      expect(stats.effects).toEqual([{ overrideId: 'override-tds', effect: 'HOLD', heldFeedValue: 3, reopens: false }]);
    });

    it('closes the correction as agreed when the feed comes to send the corrected count, writing nothing new for it', async () => {
      const { stats, write, flags, closedOverrideIds } = await corrected();

      await write(week, [line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }, { stat: SportStat.PASSING_YARDS, value: 291 }])]);

      expect(valuesOf(stats)).toEqual(['PASSING_TOUCHDOWNS=4', 'PASSING_YARDS=291']);
      expect(flags).toEqual([]);
      expect(stats.effects).toEqual([{ overrideId: 'override-tds', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: null }]);
      expect(closedOverrideIds).toEqual(['override-tds']);
    });

    it('writes the feed\'s value over a fill once the feed sends the stat, closing the fill and flagging it replaced', async () => {
      const { stats, write, flags, closedOverrideIds } = await corrected(AdminOverrideKind.FILL);

      await write(week, [line('7001', '33', [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 2 }])]);

      expect(valuesOf(stats)).toEqual(['PASSING_TOUCHDOWNS=2']);
      expect(flags).toEqual([{ overrideId: 'override-tds', flag: AutoWriteFlag.FILL_REPLACED }]);
      expect(closedOverrideIds).toEqual(['override-tds']);
    });

    it('leaves a held stat as it is when the player has no line in the read', async () => {
      const { stats, write, flags } = await corrected();

      await write(week, [line('7001', '17', [{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 2 }])]);

      expect(valuesOf(stats)).toEqual(['PASSING_TOUCHDOWNS=4', 'PASSING_YARDS=291']);
      expect(flags).toEqual([]);
    });

    it('writes a root admin\'s stats over the player\'s line, keeping the stats not named, and scores the Game once', async () => {
      const { stats, write, writer, scored } = harness();
      await write(week, box);
      scored.length = 0;

      const answer = await writer.writeAdminStats({ sportLeagueId: 'league-nfl', game: headToHeadGame('game-1', '7001'), participantId: 'mahomes', stats: [{ stat: SportStat.PASSING_TOUCHDOWNS, value: 4 }, { stat: SportStat.RECEPTIONS, value: 1 }], source: { kind: 'ADMIN', userId: 'admin-1', note: 'Official stat correction' }, at: READ_STARTED_AT });

      expect(answer.placed).toBe(true);
      expect(valuesOf(stats)).toEqual(['PASSING_TOUCHDOWNS=4', 'PASSING_YARDS=291', 'RECEPTIONS=1']);
      // A filled stat goes on the side the player's rows are already on.
      expect(stats.rows.find((row) => row.id === 'game-1|mahomes|RECEPTIONS')?.sportEventRoundMatchSideId).toBe('side-1-game-1');
      expect(scored.map((each) => each.sportEventRoundMatchGameIds)).toEqual([['game-1']]);
    });

    it('refuses a root admin\'s stats for a player with no rows in the Game who is not a side of it, writing nothing', async () => {
      const { stats, writer } = harness();

      const answer = await writer.writeAdminStats({ sportLeagueId: 'league-nfl', game: headToHeadGame('game-1', '7001'), participantId: 'rookie', stats: [{ stat: SportStat.RECEPTIONS, value: 1 }], source: { kind: 'ADMIN', userId: 'admin-1', note: 'Official stat correction' }, at: READ_STARTED_AT });

      expect(answer).toEqual({ placed: false });
      expect(stats.rows).toEqual([]);
    });

    it('empties a removed fill\'s stat, keeping its row, and scores the Game again', async () => {
      const { stats, writer, scored } = await corrected(AdminOverrideKind.FILL);
      scored.length = 0;

      await writer.emptyAdminStat({ sportLeagueId: 'league-nfl', game: headToHeadGame('game-1', '7001'), statRowId: TDS });

      expect(stats.calls).toContain(`emptyStatValue:${TDS}`);
      expect(valuesOf(stats)).toEqual(['PASSING_YARDS=291']);
      expect(scored.map((each) => each.sportEventRoundMatchGameIds)).toEqual([['game-1']]);
    });
  });
});
