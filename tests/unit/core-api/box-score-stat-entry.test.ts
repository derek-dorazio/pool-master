import { jest } from '@jest/globals';
import { AdminEntryReach, AdminOverrideFact, AdminOverrideKind, AdminOverrideLockScope, ProviderCode, ProviderSyncKind, SportStat, SportStatOrder, type AdminOverrideKey, type AdminOverrideScope, type AdminOverrideStoredValue, type FactSource, type StandingAdminOverride } from '@poolmaster/shared/domain';
import type { StatGame, StoredGamePlayerStatRow } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { BoxScoreStatEntry } from '../../../packages/core-api/src/modules/events/box-score-stat-entry';
import type { SettledResultEntryConsequence } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import { NOTHING_SETTLED, recordingEntryConsequences } from '../../support/admin-entry-consequences';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';
import { buildProviderMapping, buildSportEvent, buildSportLeague } from '../../factories';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { sportEventRowOf } from '../../support/sport-event-reads';

// A root admin's box score stats for one player in one Game (#3284): on every event, a test event
// included (#3870), each stat a correction over the feed, or a fill
// where it sent none, with one GAME_PLAYER_STAT override on its stat row opened with the write.

const EVENT_ID = 'event-1';
const GAME_ID = 'game-1';
const PLAYER = 'player-1';
const LEAGUE_ID = 'league-1';
const SLOT_ID = 'season-slot-1';
const NOW = new Date('2026-11-29T20:00:00.000Z');
const NOTE = 'The league\'s stat sheet credits 121 rushing yards.';
const ADMIN = { userId: 'admin-1', note: NOTE };

const GAME: StatGame = {
  sportEventRoundMatchGameId: GAME_ID, sportEventRoundMatchId: 'match-1', sportEventId: EVENT_ID, sportLeagueId: LEAGUE_ID, sportLeagueSeasonId: 'season-1',
  providerGameId: '7001', sides: [{ sportEventRoundMatchSideId: 'side-1', participantId: 'team-1' }], seasonSlotId: SLOT_ID,
  coveredBySettledPlayerPickContest: false, completedAt: NOW, finalBoxScoreRead: true,
};

/** One of the player's stat rows in the Game, as stored. */
function statRow(stat: SportStat, value: number, id = `row-${stat}`): StoredGamePlayerStatRow {
  return { id, sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: GAME_ID, sportEventRoundMatchSideId: 'side-1', participantId: PLAYER, stat, value };
}

interface Setup {
  isTest?: boolean;
  /** The player's rows in the Game before the entry: the feed's 112 rushing yards and one touchdown by default. */
  stored?: StoredGamePlayerStatRow[];
  standing?: StandingAdminOverride[];
  /** Whether the writer places the line: false for a player with no rows who is not a side of the Game. */
  placed?: boolean;
  /** The event, the Game or the player is not there. */
  missing?: 'event' | 'game' | 'player';
  consequence?: SettledResultEntryConsequence;
  boxScoreProvider?: ProviderCode | null;
}

function entry({ isTest = false, stored = [statRow(SportStat.RUSHING_YARDS, 112), statRow(SportStat.RUSHING_TOUCHDOWNS, 1)], standing = [], placed = true, missing, consequence = NOTHING_SETTLED, boxScoreProvider = ProviderCode.BALLDONTLIE }: Setup = {}) {
  const rows = [...stored];
  const settled = recordingEntryConsequences(consequence);
  // Each step in order: the event's lock, each read of the stats and each write, so a test can see the lock comes first.
  const steps: string[] = [];
  const writeAdminStats = jest.fn(async (input: { sportLeagueId: string; game: StatGame; participantId: string; stats: ReadonlyArray<{ stat: SportStat; value: number }>; source: FactSource; at: Date }) => {
    steps.push('write');
    if (!placed) return { placed: false as const };
    for (const { stat, value } of input.stats) {
      const index = rows.findIndex((row) => row.participantId === input.participantId && row.stat === stat);
      if (index === -1) rows.push(statRow(stat, value, `row-new-${stat}`));
      else rows[index] = { ...expectRow(rows[index]), value };
    }
    return { placed: true as const, rows: rows.filter((row) => row.participantId === input.participantId) };
  });
  const emptyAdminStat = jest.fn(async (_input: { sportLeagueId: string; game: StatGame; statRowId: string }) => undefined);
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; enteredByUserId: string | null; note: string }> = [];
  /** How many overrides each open call opened. */
  const openCalls: number[] = [];
  const closed: Array<{ overrideId: string; close: { reason: string; closedValue: AdminOverrideStoredValue | null } }> = [];
  const overrides = {
    lock: async (scope: AdminOverrideScope) => { steps.push(`lock ${scope.kind} ${scope.kind === AdminOverrideLockScope.SPORT_EVENT ? scope.sportEventId : ''}`); },
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => null,
    open: async (): Promise<StandingAdminOverride> => { throw new Error('A stat entry opens its stats\' overrides together, in one call'); },
    closeByAdmin: async (): Promise<boolean> => { throw new Error('A stat entry closes the overrides it replaces together, in one call'); },
    openMany: async (openings: ReadonlyArray<(typeof opened)[number]>) => { opened.push(...openings); openCalls.push(openings.length); },
    closeManyByAdmin: async (closes: ReadonlyArray<{ overrideId: string; close: { reason: string; closedValue: AdminOverrideStoredValue | null } }>) => { closed.push(...closes); return closes.map(({ overrideId }) => overrideId); },
    standingOverridesToWrite: async () => standing,
  };
  const service = new BoxScoreStatEntry({
    sportEvents: {
      findHandEntryState: async () => (missing === 'event' ? null : { testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.BOX_SCORES] }),
      findRowById: async (id: string) => (missing === 'event' ? null : sportEventRowOf(buildSportEvent({ id, sportLeagueId: LEAGUE_ID }))),
    },
    stats: {
      findStatGames: async () => (missing === 'game' ? [] : [GAME]),
      findStats: async (keys) => { steps.push('read stats'); return rows.filter((row) => keys.some((key) => key.participantId === row.participantId && key.stat === row.stat)); },
      findLeagueParticipantIds: async () => new Set(missing === 'player' ? [] : [PLAYER]),
    },
    sportLeagues: {
      findSyncProvidersOf: async (id: string) => buildSportLeague({ id, syncProviders: boxScoreProvider === null ? [] : [{ syncKind: ProviderSyncKind.BOX_SCORES, mapping: buildProviderMapping({ providerCode: boxScoreProvider }) }] }),
    },
    writer: { writeAdminStats, emptyAdminStat },
    overrides,
    entries: new AdminOverrideEntries({ years: OPEN_CHAMPIONSHIP_YEARS, overrides, scopeLocks: overrides }),
    consequences: settled.consequences,
    now: () => NOW,
  });
  return { service, writeAdminStats, emptyAdminStat, opened, openCalls, closed, steps, asked: settled.asked };
}

function expectRow(row: StoredGamePlayerStatRow | undefined): StoredGamePlayerStatRow {
  if (row === undefined) throw new Error('No such stat row');
  return row;
}

const PLACE = { sportEventId: EVENT_ID, gameId: GAME_ID, participantId: PLAYER };

describe('BoxScoreStatEntry.enter', () => {
  it('saves corrected and new stats on a synced event as the admin\'s, opening a CORRECTION on the fed stat\'s row and a FILL on the new one, each with the admin and the note, in one open call', async () => {
    const { service, writeAdminStats, opened, openCalls } = entry();

    const answered = await service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 121 }, { stat: SportStat.RECEPTIONS, value: 2 }], ADMIN);

    expect(writeAdminStats).toHaveBeenCalledWith(expect.objectContaining({ participantId: PLAYER, stats: [{ stat: SportStat.RUSHING_YARDS, value: 121 }, { stat: SportStat.RECEPTIONS, value: 2 }], source: { kind: 'ADMIN', userId: 'admin-1', note: NOTE } }));
    expect(opened).toEqual([
      expect.objectContaining({ subject: { fact: AdminOverrideFact.GAME_PLAYER_STAT, subjectId: 'row-RUSHING_YARDS' }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: 'admin-1', note: NOTE }),
      expect.objectContaining({ subject: { fact: AdminOverrideFact.GAME_PLAYER_STAT, subjectId: 'row-new-RECEPTIONS' }, kind: AdminOverrideKind.FILL, enteredByUserId: 'admin-1', note: NOTE }),
    ]);
    expect(openCalls).toEqual([2]);
    expect(answered.entry).toEqual(NOTHING_SETTLED);
    expect(answered.stats).toEqual([{ stat: SportStat.RUSHING_TOUCHDOWNS, value: 1 }, { stat: SportStat.RUSHING_YARDS, value: 121 }, { stat: SportStat.RECEPTIONS, value: 2 }].sort((a, b) => SportStatOrder.orderIndex[a.stat] - SportStatOrder.orderIndex[b.stat]));
  });

  it('answers the player\'s line in the stats\' own order, whatever order the request named them in', async () => {
    const { service } = entry({ stored: [] });

    const { stats } = await service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 80 }, { stat: SportStat.PASSING_YARDS, value: 250 }], ADMIN);

    expect(stats.map(({ stat }) => stat)).toEqual([SportStat.PASSING_YARDS, SportStat.RUSHING_YARDS]);
  });

  it('takes the event\'s lock before it reads the player\'s stats on a synced event, so the box score sync\'s write never comes between the read and the entry', async () => {
    const { service, steps } = entry();

    await service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN);

    expect(steps).toEqual([`lock SPORT_EVENT ${EVENT_ID}`, 'read stats', 'write']);
  });

  it('asks the settled-slot step about the Game\'s own Season slot before it writes, and answers what the entry did', async () => {
    const resettle: SettledResultEntryConsequence = { reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: { seasonSlotId: SLOT_ID, resettles: { contests: 1, leagues: 1 } }, resettleQueued: { seasonSlotId: SLOT_ID, dueAt: NOW } };
    const { service, asked } = entry({ consequence: resettle });

    await expect(service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN)).resolves.toMatchObject({ entry: resettle });

    expect(asked).toEqual([[{ sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], changedGames: [] }]]);
  });

  it('takes stats entered on a test event no provider feeds as on a synced one: the note is required, and the entry opens the same overrides', async () => {
    const test = entry({ isTest: true });
    const synced = entry();

    await expect(test.service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await test.service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN);
    await synced.service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN);

    expect(test.opened.length).toBeGreaterThan(0);
    expect(test.opened).toEqual(synced.opened);
  });

  it.each([
    ['a stat named twice', {}, [{ stat: SportStat.RUSHING_YARDS, value: 121 }, { stat: SportStat.RUSHING_YARDS, value: 122 }], ADMIN, 'BAD_REQUEST', 400],
    ['no note', {}, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], { userId: 'admin-1', note: null }, 'ADMIN_OVERRIDE_NOTE_REQUIRED', 422],
    ['no such event', { missing: 'event' as const }, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN, 'EVENT_NOT_FOUND', 404],
    ['a Game not in the event', { missing: 'game' as const }, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN, 'BOX_SCORE_GAME_NOT_FOUND', 404],
    ['a player not of the event\'s league', { missing: 'player' as const }, [{ stat: SportStat.RUSHING_YARDS, value: 121 }], ADMIN, 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE', 422],
    ['a stat the player already holds at that value', {}, [{ stat: SportStat.RUSHING_YARDS, value: 112 }], ADMIN, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409],
  ] as const)('refuses %s, writing and opening nothing', async (_case, setup, stats, admin, code, statusCode) => {
    const { service, writeAdminStats, opened } = entry(setup);

    await expect(service.enter(PLACE, stats, admin)).rejects.toMatchObject({ code, statusCode });

    expect(writeAdminStats).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it('refuses 422 BOX_SCORE_PLAYER_NOT_IN_GAME for a player the writer cannot place, opening no override', async () => {
    const { service, opened } = entry({ stored: [], placed: false });

    await expect(service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 40 }], ADMIN)).rejects.toMatchObject({ code: 'BOX_SCORE_PLAYER_NOT_IN_GAME', statusCode: 422 });

    expect(opened).toEqual([]);
  });

  it('refuses 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed\'s value a standing correction holds out, writing nothing', async () => {
    const correction = standingOverrideOn(GAME_ID, { id: 'held', subjectId: 'row-RUSHING_YARDS', kind: AdminOverrideKind.CORRECTION, heldFeedValue: 112, ...factAt(AdminOverrideFact.GAME_PLAYER_STAT) });
    const { service, writeAdminStats } = entry({ stored: [statRow(SportStat.RUSHING_YARDS, 121)], standing: [correction] });

    await expect(service.enter(PLACE, [{ stat: SportStat.RUSHING_YARDS, value: 112 }], ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', statusCode: 409 });

    expect(writeAdminStats).not.toHaveBeenCalled();
  });
});

describe('BoxScoreStatEntry.writeStat, an override action\'s write of one stat', () => {
  const STAT_PLACE = { ...PLACE, stat: SportStat.RUSHING_YARDS };

  it('writes a value back through the box score writer with the action\'s source', async () => {
    const { service, writeAdminStats, emptyAdminStat } = entry();
    const source: FactSource = { kind: 'ADMIN', userId: 'admin-1', note: NOTE };

    await service.writeStat(STAT_PLACE, 121, source);

    expect(writeAdminStats).toHaveBeenCalledWith(expect.objectContaining({ participantId: PLAYER, stats: [{ stat: SportStat.RUSHING_YARDS, value: 121 }], source }));
    expect(emptyAdminStat).not.toHaveBeenCalled();
  });

  it('empties a removed fill\'s stat by its stored row, and does nothing for a stat not stated', async () => {
    const { service, emptyAdminStat, writeAdminStats } = entry();
    const source: FactSource = { kind: 'ADMIN', userId: 'admin-1', note: NOTE };

    await service.writeStat(STAT_PLACE, null, source);
    await service.writeStat({ ...STAT_PLACE, stat: SportStat.RECEPTIONS }, null, source);

    expect(emptyAdminStat).toHaveBeenCalledTimes(1);
    expect(emptyAdminStat).toHaveBeenCalledWith({ sportLeagueId: LEAGUE_ID, game: GAME, statRowId: 'row-RUSHING_YARDS' });
    expect(writeAdminStats).not.toHaveBeenCalled();
  });
});

describe('BoxScoreStatEntry.boxScoreProviderOf', () => {
  it('answers the provider the event\'s league reads box scores from, and null where none is selected or the event is gone', async () => {
    await expect(entry().service.boxScoreProviderOf(EVENT_ID)).resolves.toBe(ProviderCode.BALLDONTLIE);
    await expect(entry({ boxScoreProvider: null }).service.boxScoreProviderOf(EVENT_ID)).resolves.toBeNull();
    await expect(entry({ missing: 'event' }).service.boxScoreProviderOf(EVENT_ID)).resolves.toBeNull();
  });
});
