/**
 * The box score adapter's writes over a Prisma double (#3284): which rows a Game's box score write
 * deletes, inserts and writes in place when a root admin's override holds some of them, and how a
 * held stat row is taken away. That the override's key refuses a held row's delete, and the
 * statements each write costs, are proved against Postgres in game-player-stats.integration.ts.
 */
import { expect } from '@jest/globals';
import { AdminOverrideCloseReason, ProviderCode, SportStat } from '@poolmaster/shared/domain';
import type { GamePlayerStatRow } from '@poolmaster/shared/db';
import { PrismaGamePlayerStatRepository } from '../../../packages/core-api/src/adapters/prisma-game-player-stat-repository';
import { PrismaAdminOverrideSyncEffectWriter } from '../../../packages/core-api/src/adapters/prisma-admin-override-repository';
import { unitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { asAppClient, asOwnerClient } from '../../support/prisma-double';
import { rowLocksOver } from '../../support/lock-code';
import { withUnitOfWork } from '../../support/unit-of-work';
import { JOB_UNIT_OF_WORK } from '../../support/system-config';

const GAME_ID = 'game-1';
const AT = new Date('2026-11-29T20:00:00.000Z');

/** One of player-1's lines in Game 1, as the writer sends it. */
function line(stat: SportStat, value: number, participantId = 'player-1'): GamePlayerStatRow {
  return { sportEventRoundMatchId: 'match-1', sportEventRoundMatchGameId: GAME_ID, sportEventRoundMatchSideId: 'side-1', participantId, stat, value };
}

/** The adapter over a double whose rows left after the delete are `held` (those an override names). */
function repository(held: Array<{ id: string; participantId: string; stat: SportStat; value: number | null }> = []) {
  const stat = {
    deleteMany: jest.fn(async (_args: unknown) => ({ count: 0 })),
    findMany: jest.fn(async (_args: unknown) => held.map((row) => ({ ...row, sportEventRoundMatchGameId: GAME_ID }))),
    createMany: jest.fn(async (_args: unknown) => ({ count: 0 })),
    update: jest.fn(async (_args: unknown) => ({})),
    updateMany: jest.fn(async (_args: unknown) => ({ count: 1 })),
  };
  const adminOverride = { deleteMany: jest.fn(async (_args: unknown) => ({ count: 0 })), updateMany: jest.fn(async (_args: unknown) => ({ count: 1 })) };
  const executeRaw = jest.fn(async () => 0);
  const prisma = asAppClient(withUnitOfWork({ sportEventRoundMatchGamePlayerStat: stat, adminOverride, $executeRaw: executeRaw }));
  const repo = new PrismaGamePlayerStatRepository(asOwnerClient<'events'>(prisma), rowLocksOver(prisma), new PrismaAdminOverrideSyncEffectWriter(asOwnerClient<'adminOverrides'>(prisma)));
  /** Runs the write in a unit of work, as the writer's job or route does. */
  const inUnit = <Result>(work: () => Promise<Result>) => unitOfWork(prisma, work, JOB_UNIT_OF_WORK);
  return { repo, stat, adminOverride, executeRaw, inUnit };
}

describe('PrismaGamePlayerStatRepository.replaceGameStats', () => {
  it('asks the database nothing for no Games, and refuses a row of a Game it was not told it writes', async () => {
    const { repo, stat, inUnit } = repository();

    await inUnit(() => repo.replaceGameStats({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: [], rows: [line(SportStat.POINTS, 12)] }));
    await expect(inUnit(() => repo.replaceGameStats({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: ['game-2'], rows: [line(SportStat.POINTS, 12)] })))
      .rejects.toThrow('A stat row of Game game-1 was given, which is not one of the Games named.');
    expect(stat.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes only the Games\' rows no override names, then inserts every row given, under the Games\' lock', async () => {
    const { repo, stat, executeRaw, inUnit } = repository();

    await inUnit(() => repo.replaceGameStats({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: [GAME_ID], rows: [line(SportStat.POINTS, 12), line(SportStat.ASSISTS, 3)] }));

    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(stat.deleteMany).toHaveBeenCalledWith({ where: { sportEventRoundMatchGameId: { in: [GAME_ID] }, adminOverrides: { none: {} } } });
    expect(stat.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ sportLeagueId: 'league-1', participantId: 'player-1', stat: SportStat.POINTS, value: 12 }),
      expect.objectContaining({ sportLeagueId: 'league-1', participantId: 'player-1', stat: SportStat.ASSISTS, value: 3 }),
    ] });
    expect(stat.update).not.toHaveBeenCalled();
  });

  it('leaves a held row out of the insert and writes it in place only where the value sent differs, another player\'s same stat inserted', async () => {
    const { repo, stat, inUnit } = repository([
      { id: 'held-points', participantId: 'player-1', stat: SportStat.POINTS, value: 12 },
      { id: 'held-assists', participantId: 'player-1', stat: SportStat.ASSISTS, value: 3 },
    ]);

    await inUnit(() => repo.replaceGameStats({
      sportLeagueId: 'league-1',
      sportEventRoundMatchGameIds: [GAME_ID],
      rows: [line(SportStat.POINTS, 15), line(SportStat.ASSISTS, 3), line(SportStat.POINTS, 9, 'player-2')],
    }));

    expect(stat.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ participantId: 'player-2', stat: SportStat.POINTS, value: 9 })] });
    expect(stat.update.mock.calls).toEqual([[{ where: { id: 'held-points' }, data: { value: 15 } }]]);
  });

  it('empties a held row the write no longer sends, as a free row is deleted, and writes a stat sent again into an emptied row in place', async () => {
    const { repo, stat, inUnit } = repository([
      { id: 'held-points', participantId: 'player-1', stat: SportStat.POINTS, value: 12 },
      { id: 'emptied-assists', participantId: 'player-1', stat: SportStat.ASSISTS, value: null },
    ]);

    await inUnit(() => repo.replaceGameStats({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: [GAME_ID], rows: [line(SportStat.ASSISTS, 4)] }));

    expect(stat.createMany).toHaveBeenCalledWith({ data: [] });
    expect(stat.update.mock.calls).toEqual([
      [{ where: { id: 'held-points' }, data: { value: null } }],
      [{ where: { id: 'emptied-assists' }, data: { value: 4 } }],
    ]);
  });

  it('applies the sync\'s effects on the overrides it reached in the same write, and none when it sends none', async () => {
    const { repo, adminOverride, inUnit } = repository();
    const rows = [line(SportStat.POINTS, 12)];

    await inUnit(() => repo.replaceGameStats({ sportLeagueId: 'league-1', sportEventRoundMatchGameIds: [GAME_ID], rows }));
    expect(adminOverride.updateMany).not.toHaveBeenCalled();

    await inUnit(() => repo.replaceGameStats({
      sportLeagueId: 'league-1', sportEventRoundMatchGameIds: [GAME_ID], rows,
      enterableFacts: { source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }, at: AT, overrideEffects: [{ effect: 'CLOSE', overrideId: 'override-1', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: 12 }] },
    }));
    expect(adminOverride.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'override-1' }) }));
  });
});

describe('PrismaGamePlayerStatRepository.emptyStatValue', () => {
  it('empties the stat row\'s value in its own Game, deleting neither the row nor the overrides that keyed it', async () => {
    const { repo, stat, adminOverride, inUnit } = repository();

    await inUnit(() => repo.emptyStatValue({ sportEventRoundMatchGameId: GAME_ID, statRowId: 'row-1' }));

    expect(stat.updateMany).toHaveBeenCalledWith({ where: { id: 'row-1', sportEventRoundMatchGameId: GAME_ID }, data: { value: null } });
    expect(stat.deleteMany).not.toHaveBeenCalled();
    expect(adminOverride.deleteMany).not.toHaveBeenCalled();
  });
});

describe('PrismaGamePlayerStatRepository.findGameStats', () => {
  it('asks the database nothing for no Games', async () => {
    const { repo, stat } = repository();

    await expect(repo.findGameStats([])).resolves.toEqual([]);
    expect(stat.findMany).not.toHaveBeenCalled();
  });

  it('answers only the stated stats, leaving out by the one rule an emptied row the read takes with the Games\' rows: a stat not stated, as no row is', async () => {
    const { repo, stat } = repository([
      { id: 'points', participantId: 'player-1', stat: SportStat.POINTS, value: 12 },
      { id: 'emptied-assists', participantId: 'player-1', stat: SportStat.ASSISTS, value: null },
    ]);

    await expect(repo.findGameStats([GAME_ID])).resolves.toEqual([expect.objectContaining({ id: 'points', value: 12 })]);
    expect(stat.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { sportEventRoundMatchGameId: { in: [GAME_ID] } } }));
  });
});

describe('PrismaGamePlayerStatRepository.findStatGames', () => {
  const game = (overrides: { providerMappings?: Array<{ externalId: string }>; sideParticipantId?: string | null; finalBoxScoreAt?: Date | null }) => ({
    id: GAME_ID, sportEventId: 'event-1', sportEventRoundMatchId: 'match-1', completedAt: AT, finalBoxScoreAt: overrides.finalBoxScoreAt ?? null,
    providerMappings: overrides.providerMappings ?? [],
    match: { sportEvent: { sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' }, sides: [{ id: 'side-1', sportEventParticipant: overrides.sideParticipantId === null ? null : { participantId: overrides.sideParticipantId ?? 'team-1' } }] },
    eventSlot: { sportLeagueSeasonCompetitionSlotId: 'season-slot-1' },
  });

  it('answers each Game with its provider id, its sides\' participants, its slot and whether its final box score was read', async () => {
    const findMany = jest.fn(async (_args: unknown) => [game({ providerMappings: [{ externalId: '7001' }], finalBoxScoreAt: AT })]);
    const repo = new PrismaGamePlayerStatRepository(asOwnerClient<'events'>({ sportEventRoundMatchGame: { findMany } }), rowLocksOver(asAppClient({})), { applySyncEffects: jest.fn() });

    await expect(repo.findStatGames({ sportLeagueId: 'league-1', providerCode: ProviderCode.BALLDONTLIE, sportEventRoundMatchGameIds: [GAME_ID] })).resolves.toEqual([{
      sportEventRoundMatchGameId: GAME_ID, sportEventRoundMatchId: 'match-1', sportEventId: 'event-1', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1',
      providerGameId: '7001', sides: [{ sportEventRoundMatchSideId: 'side-1', participantId: 'team-1' }], seasonSlotId: 'season-slot-1',
      completedAt: AT, finalBoxScoreRead: true,
    }]);
  });

  it('answers a test Game, written by no provider, with no provider id, a side with no participant yet as null, and asks nothing for no Games', async () => {
    const findMany = jest.fn(async (_args: unknown) => [game({ sideParticipantId: null })]);
    const repo = new PrismaGamePlayerStatRepository(asOwnerClient<'events'>({ sportEventRoundMatchGame: { findMany } }), rowLocksOver(asAppClient({})), { applySyncEffects: jest.fn() });

    const [found] = await repo.findStatGames({ sportLeagueId: 'league-1', providerCode: null, sportEventRoundMatchGameIds: [GAME_ID] });

    expect(found).toMatchObject({ providerGameId: null, sides: [{ sportEventRoundMatchSideId: 'side-1', participantId: null }], finalBoxScoreRead: false });
    await expect(repo.findStatGames({ sportLeagueId: 'league-1', providerCode: null, sportEventRoundMatchGameIds: [] })).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('findProviderGameIds selects each Game\'s mapping alone, no match side or slot, answers the ids in the order asked leaving out an unmapped Game, and asks nothing for no Games', async () => {
    const findMany = jest.fn(async (_args: unknown) => [
      { id: 'game-2', providerMappings: [{ externalId: '7002' }] },
      { id: 'game-unmapped', providerMappings: [] },
      { id: GAME_ID, providerMappings: [{ externalId: '7001' }] },
    ]);
    const repo = new PrismaGamePlayerStatRepository(asOwnerClient<'events'>({ sportEventRoundMatchGame: { findMany } }), rowLocksOver(asAppClient({})), { applySyncEffects: jest.fn() });
    const ask = { sportLeagueId: 'league-1', providerCode: ProviderCode.BALLDONTLIE };

    await expect(repo.findProviderGameIds({ ...ask, sportEventRoundMatchGameIds: [GAME_ID, 'game-unmapped', 'game-2'] })).resolves.toEqual(['7001', '7002']);
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: [GAME_ID, 'game-unmapped', 'game-2'] }, match: { sportEvent: { sportLeagueId: 'league-1' } } },
      select: { id: true, providerMappings: { where: { sportLeagueProviderMapping: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE } } } }, select: { externalId: true } } },
    });
    await expect(repo.findProviderGameIds({ ...ask, sportEventRoundMatchGameIds: [] })).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for no slots', async () => {
    const repo = new PrismaGamePlayerStatRepository(asOwnerClient<'events'>({}), rowLocksOver(asAppClient({})), { applySyncEffects: jest.fn() });

    await expect(repo.findLatestFinalBoxScoreAt([])).resolves.toBeNull();
    await expect(repo.findFinalBoxScoreAwaitedGames([])).resolves.toEqual([]);
  });
});
