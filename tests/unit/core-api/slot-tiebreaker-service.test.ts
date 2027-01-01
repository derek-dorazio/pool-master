import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { BackgroundJobType, MatchStatus, SlotKind, SlotPollStatus, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type BackgroundJobRequest, type ProviderSyncFindingRaise } from '@poolmaster/shared/domain';
import type { SlotTiebreakerWrite } from '@poolmaster/shared/db';
import type { SlotTiebreakerGame, SlotTiebreakerState } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-reader';
import { SlotTiebreakerService, type SlotTiebreakerServiceDeps } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { toSportEventSlotTiebreakerDto } from '../../../packages/core-api/src/mappers/slot-tiebreaker.mapper';
import { testDomainEvents } from '../../support/domain-events';
import { recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { fakeLogger } from '../../support/fake-logger';
import { expectDefined } from '../../support/expect-defined';
import { testEventResults } from '../../support/event-results';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

// An event slot's tiebreaker game (#2048) over an in-memory slot store: the rule's runs, a root
// admin's choice and its refusals, and the view the Slots tab reads. Real Postgres is in
// tests/integration/core-api/slot-tiebreaker.integration.ts.

const EVENT_ID = 'event-1';
const NOW = new Date('2027-01-10T12:00:00.000Z');
const EARLY = new Date('2027-01-10T18:00:00.000Z');
const LATE = new Date('2027-01-12T01:15:00.000Z');
const PAST = new Date('2027-01-09T18:00:00.000Z');
const NEXT_WEEK = new Date('2027-01-17T18:00:00.000Z');
const NEXT_WEEK_LATE = new Date('2027-01-18T01:15:00.000Z');
/** A slot lock already passed at NOW, before any of its games kicks off. */
const LOCK_PASSED = new Date('2027-01-10T11:00:00.000Z');

function game(id: string, scheduledDate: Date | null, overrides: Partial<SlotTiebreakerGame> = {}): SlotTiebreakerGame {
  return { id, sportEventRoundMatchId: `match-${id}`, gameNumber: 1, scheduledDate, roundNumber: 1, status: MatchStatus.SCHEDULED, moved: false, participantIds: [], ranked: false, ...overrides };
}

function slot(overrides: Partial<SlotTiebreakerState> = {}): SlotTiebreakerState {
  return {
    sportEventId: 'event-1',
    sportEventSlotId: 'event-slot-1',
    seasonSlotId: 'season-slot-1',
    sportLeagueId: 'league-1',
    kindDefinition: kindDefinitionOf(SlotKind.WEEK),
    pollStatus: SlotPollStatus.NOT_POLLED,
    tiebreakerGameId: null,
    chosen: null,
    locksAt: null,
    games: [game('g-1', EARLY), game('g-2', LATE)],
    ...overrides,
  };
}

/** A write as the slot store keeps it: the slot, its game, and the admin's choice, if one. */
type SavedWrite = Pick<SlotTiebreakerWrite, 'sportEventSlotId' | 'tiebreakerGameId' | 'chosen'>;

/**
 * The service over an in-memory slot store. A slot in `changedSinceRead` stands for one a root
 * admin or another run wrote after the rule read it: as in Postgres, the rule's write to it does
 * not land (#3401). Each save records the writes made (without what the rule read, kept in `reads`)
 * and the jobs that follow them.
 */
function setup(slots: SlotTiebreakerState[], changedSinceRead: readonly string[] = []) {
  const saved: { writes: readonly SavedWrite[]; jobs: readonly BackgroundJobRequest[] }[] = [];
  const reads: Array<{ sportEventSlotId: string; read: unknown }> = [];
  const statedSlot = (sportEventSlotId: string) => expectDefined(slots.find((slot) => slot.sportEventSlotId === sportEventSlotId), 'slot');
  const lockFactsOf = ({ locksAt, kindDefinition, sportLeagueId }: SlotTiebreakerState) => ({ locksAt, kindDefinition, sportLeagueId });
  /** The slots each run asked the polls of: only those the rule chooses a game for. */
  const pollsAsked: string[][] = [];
  /** The slots each run asked the lock of: only those whose own game does not settle it. */
  const locksAsked: string[][] = [];
  const read: SlotTiebreakerServiceDeps['slots'] = {
    // The poll and each game's place in it are the test slot's own, answered for the slots asked about.
    withPolls: async (asked) => {
      pollsAsked.push(asked.map((each) => each.sportEventSlotId));
      return asked.map((each) => {
        const { pollStatus, games } = statedSlot(each.sportEventSlotId);
        return { ...each, pollStatus, games };
      });
    },
    withLocks: async (asked) => {
      locksAsked.push(asked.map((each) => each.sportEventSlotId));
      return asked.map((each) => ({ ...each, ...lockFactsOf(statedSlot(each.sportEventSlotId)) }));
    },
    findChoices: jest.fn(async (sportEventId: string) => slots.filter((slot) => slot.sportEventId === sportEventId)),
    findChoice: jest.fn(async (sportEventId: string, seasonSlotId: string) => slots.find((slot) => slot.sportEventId === sportEventId && slot.seasonSlotId === seasonSlotId) ?? null),
  };
  const games: SlotTiebreakerServiceDeps['games'] = {
    findBySportEvents: jest.fn(async (sportEventIds: readonly string[]) => slots.filter((slot) => sportEventIds.includes(slot.sportEventId))),
    findRuleSlot: jest.fn(async (sportEventId: string, seasonSlotId: string) => slots.find((slot) => slot.sportEventId === sportEventId && slot.seasonSlotId === seasonSlotId) ?? null),
    saveTiebreakerGames: jest.fn(async (writes, followUps) => {
      const written = writes.filter((write) => write.chosen !== null || !changedSinceRead.includes(write.sportEventSlotId));
      for (const write of writes) if ('read' in write) reads.push({ sportEventSlotId: write.sportEventSlotId, read: write.read });
      if (written.length > 0) {
        saved.push({ writes: written.map(({ sportEventSlotId, tiebreakerGameId, chosen }) => ({ sportEventSlotId, tiebreakerGameId, chosen })), jobs: await followUps(written) });
      }
      return written;
    }),
  };
  const raise = jest.fn(async (_raises: readonly ProviderSyncFindingRaise[]) => undefined);
  const notice = recordingSportEventChangedNotice();
  const eventResults = testEventResults();
  const service = calledVia(new SlotTiebreakerService({ years: OPEN_CHAMPIONSHIP_YEARS, eventResults, slots: read, games, eventRows: { lockForWrite: async () => undefined }, findings: { raise }, domainEvents: testDomainEvents({ sportEventChanged: notice }), now: () => NOW, logger: fakeLogger() }), viaJobHandler);
  // The event's new results version and its board rebuild, from the results step after the write (#3113).
  const resultJobs = () => eventResults.jobs.flat().map((job) => job.type);
  return { service, saved, reads, locksAsked, pollsAsked, raise, notice, eventResults, resultJobs };
}

describe('SlotTiebreakerService.refresh', () => {
  it('names the latest start by the rule, writing it with the event\'s leaderboard rebuild', async () => {
    const { resultJobs, service, saved, raise } = setup([slot()]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [EVENT_ID] });

    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: 'g-2', chosen: null }]);
    expect(saved[0]?.jobs).toEqual([]);
    expect(resultJobs()).toEqual([BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]);
    expect(raise).toHaveBeenCalledWith([]);
  });

  it('[leaves-others] chooses one slot\'s game alone when only that slot\'s Games moved, leaving the event\'s other slots and the event\'s results to its caller, and nothing for a slot the event does not play', async () => {
    const { service, saved, resultJobs } = setup([slot(), slot({ sportEventSlotId: 'event-slot-2', seasonSlotId: 'season-slot-2' })]);

    expect(await service.refreshHeldSlot(EVENT_ID, 'season-slot-2')).toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [EVENT_ID] });
    expect(await service.refreshHeldSlot(EVENT_ID, 'season-slot-9')).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });

    expect(saved.map(({ writes }) => writes)).toEqual([[{ sportEventSlotId: 'event-slot-2', tiebreakerGameId: 'g-2', chosen: null }]]);
    expect(resultJobs()).toEqual([]);
  });

  it('writes nothing when the rule\'s game is already the slot\'s, when the slot\'s game has started, or when a root admin chose it', async () => {
    const { service, saved, locksAsked, pollsAsked } = setup([
      slot({ tiebreakerGameId: 'g-2' }),
      slot({ sportEventSlotId: 'started', tiebreakerGameId: 'g-1', games: [game('g-1', PAST), game('g-2', LATE)] }),
      slot({ sportEventSlotId: 'chosen', tiebreakerGameId: 'g-1', chosen: { at: PAST, byUserId: 'admin-1' } }),
    ]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    expect(saved).toEqual([]);
    // The started and the chosen game settle it by themselves: no owner is asked about their slots.
    expect(locksAsked).toEqual([['event-slot-1']]);
    expect(pollsAsked).toEqual([['event-slot-1']]);
  });

  it('keeps the slot\'s game once the slot\'s lock has passed, though neither game has started and the rule would now choose another (#3078)', async () => {
    const { service, saved, pollsAsked } = setup([slot({ tiebreakerGameId: 'g-1', locksAt: LOCK_PASSED })]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    expect(saved).toEqual([]);
    // A locked slot's poll is asked of no one.
    expect(pollsAsked).toEqual([[]]);
  });

  it('still replaces the game of a slot whose lock has passed when that game is cancelled, raising a finding (#3078)', async () => {
    const { service, saved, raise } = setup([slot({ tiebreakerGameId: 'g-2', locksAt: LOCK_PASSED, games: [game('g-1', EARLY), game('g-2', LATE, { status: MatchStatus.CANCELLED })] })]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 1, replacedCount: 1, changedEventIds: [EVENT_ID] });
    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: 'g-1', chosen: null }]);
    expect(raise).toHaveBeenCalledWith([expect.objectContaining({ kind: ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED, seasonSlotId: 'season-slot-1' })]);
  });

  it('replaces a cancelled game, though it had started, and a root admin\'s moved choice, clearing the choice and raising a finding for each', async () => {
    const { service, saved, raise } = setup([
      slot({ tiebreakerGameId: 'g-2', games: [game('g-1', PAST), game('g-2', PAST, { status: MatchStatus.CANCELLED })] }),
      slot({ sportEventSlotId: 'moved', tiebreakerGameId: 'g-2', chosen: { at: PAST, byUserId: 'admin-1' }, games: [game('g-1', EARLY), game('g-2', LATE, { moved: true })] }),
    ]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 2, replacedCount: 2, changedEventIds: [EVENT_ID] });

    expect(saved[0]?.writes.map((write) => [write.sportEventSlotId, write.tiebreakerGameId, write.chosen])).toEqual([['event-slot-1', 'g-1', null], ['moved', 'g-1', null]]);
    const replaced = { kind: ProviderSyncFindingKind.TIEBREAKER_GAME_REPLACED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: 'league-1', sportEventId: EVENT_ID };
    expect(raise.mock.calls[0]?.[0].map(({ kind, severity, sportLeagueId, sportEventId }) => ({ kind, severity, sportLeagueId, sportEventId }))).toEqual([replaced, replaced]);
  });

  it('clears the slot\'s game when its only game is cancelled and no other can be chosen', async () => {
    const { service, saved } = setup([slot({ tiebreakerGameId: 'g-1', games: [game('g-1', EARLY, { status: MatchStatus.CANCELLED })] })]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 1, replacedCount: 1, changedEventIds: [EVENT_ID] });
    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: null, chosen: null }]);
  });

  it('hands each rule write the slot\'s game and admin choice as it read them, so the write lands only while the slot still holds them', async () => {
    const { service, reads } = setup([slot(), slot({ sportEventSlotId: 'moved', tiebreakerGameId: 'g-2', chosen: { at: PAST, byUserId: 'admin-1' }, games: [game('g-1', EARLY), game('g-2', LATE, { moved: true })] })]);

    await service.refresh([EVENT_ID]);

    expect(reads).toEqual([
      { sportEventSlotId: 'event-slot-1', read: { tiebreakerGameId: null, chosenAt: null } },
      { sportEventSlotId: 'moved', read: { tiebreakerGameId: 'g-2', chosenAt: PAST } },
    ]);
  });

  it('counts, raises, tells and rebuilds for no slot whose rule write did not land because a root admin chose its game after the read', async () => {
    const { service, saved, raise, notice } = setup([
      slot({ tiebreakerGameId: 'g-2', games: [game('g-1', EARLY), game('g-2', LATE, { status: MatchStatus.CANCELLED })] }),
    ], ['event-slot-1']);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });

    expect(saved).toEqual([]);
    expect(raise).toHaveBeenCalledWith([]);
    expect(notice.tiebreakerGamesChangedJobs).not.toHaveBeenCalled();
  });

  it('follows up only the slots written when one of an event\'s rule writes did not land: the event\'s rebuild, and a change told for the written slot alone', async () => {
    const { resultJobs, service, saved, notice } = setup([
      slot({ tiebreakerGameId: 'g-1' }),
      slot({ sportEventSlotId: 'taken', seasonSlotId: 'season-slot-2', tiebreakerGameId: 'g-1' }),
    ], ['taken']);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [EVENT_ID] });

    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: 'g-2', chosen: null }]);
    expect(notice.tiebreakerGamesChangedJobs).toHaveBeenCalledWith(EVENT_ID, [{ seasonSlotId: 'season-slot-1', tiebreakerGameId: 'g-2' }]);
    expect(resultJobs()).toEqual([BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]);
    expect(saved[0]?.jobs.map((job) => job.type)).toEqual([BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]);
  });
});

describe('SlotTiebreakerService.refresh on a polled week (#2165)', () => {
  it('chooses no game while the week\'s poll is awaited more than a day before its first game, so it never chooses one and switches when the poll arrives', async () => {
    const { service, saved } = setup([slot({ pollStatus: SlotPollStatus.AWAITED, games: [game('g-1', NEXT_WEEK), game('g-2', NEXT_WEEK_LATE)] })]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 0, replacedCount: 0, changedEventIds: [] });
    expect(saved).toEqual([]);
  });

  it('stops waiting for a poll still missing within a day of the week\'s first game, choosing among every game', async () => {
    const { service, saved } = setup([slot({ pollStatus: SlotPollStatus.AWAITED })]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [EVENT_ID] });
    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: 'g-2', chosen: null }]);
  });

  it('chooses the latest game with a ranked team once the poll is set, passing over a later unranked game', async () => {
    const { service, saved } = setup([slot({ pollStatus: SlotPollStatus.SET, games: [game('g-1', EARLY, { ranked: true }), game('g-2', LATE)] })]);

    expect(await service.refresh([EVENT_ID])).toEqual({ changedCount: 1, replacedCount: 0, changedEventIds: [EVENT_ID] });
    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: 'g-1', chosen: null }]);
  });
});

describe('SlotTiebreakerService, telling the entries that guessed a replaced game', () => {
  it('tells each slot whose game the rule replaced by another, with the new game and its start, in the same write', async () => {
    const { resultJobs, service, saved, notice } = setup([
      slot({ tiebreakerGameId: 'g-1' }),
      slot({ sportEventSlotId: 'cancelled', seasonSlotId: 'season-slot-2', tiebreakerGameId: 'g-2', games: [game('g-1', EARLY), game('g-2', LATE, { status: MatchStatus.CANCELLED })] }),
    ]);

    await service.refresh([EVENT_ID]);

    expect(notice.tiebreakerGamesChangedJobs).toHaveBeenCalledWith(EVENT_ID, [
      { seasonSlotId: 'season-slot-1', tiebreakerGameId: 'g-2' },
      { seasonSlotId: 'season-slot-2', tiebreakerGameId: 'g-1' },
    ]);
    expect(resultJobs()).toEqual([BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]);
    expect(saved[0]?.jobs.map((job) => job.type)).toEqual([BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS]);
  });

  it('tells nobody when a slot gets its first game or is left with none, since no guess was made on a game', async () => {
    const { resultJobs, service, saved, notice } = setup([
      slot(),
      slot({ sportEventSlotId: 'emptied', seasonSlotId: 'season-slot-2', tiebreakerGameId: 'g-1', games: [game('g-1', EARLY, { status: MatchStatus.CANCELLED })] }),
    ]);

    await service.refresh([EVENT_ID]);

    expect(notice.tiebreakerGamesChangedJobs).not.toHaveBeenCalled();
    expect(saved[0]?.jobs).toEqual([]);
    expect(resultJobs()).toEqual([BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS]);
  });

  it('tells a root admin\'s choice of another game, and not a choice of the game the slot already has', async () => {
    const { service, notice } = setup([slot({ tiebreakerGameId: 'g-2' }), slot({ sportEventSlotId: 'same', seasonSlotId: 'season-slot-2', tiebreakerGameId: 'g-1' })]);

    await service.chooseTiebreakerGame(EVENT_ID, 'season-slot-1', 'g-1', 'admin-1');
    await service.chooseTiebreakerGame(EVENT_ID, 'season-slot-2', 'g-1', 'admin-1');

    expect(notice.tiebreakerGamesChangedJobs.mock.calls).toEqual([[EVENT_ID, [{ seasonSlotId: 'season-slot-1', tiebreakerGameId: 'g-1' }]]]);
  });
});

describe('SlotTiebreakerService.chooseTiebreakerGame', () => {
  it('keeps a root admin\'s choice with who made it and when, and answers the slot as the dialog reads it', async () => {
    const { service, saved } = setup([slot({ tiebreakerGameId: 'g-2' })]);

    const view = await service.chooseTiebreakerGame(EVENT_ID, 'season-slot-1', 'g-1', 'admin-1');

    expect(saved[0]?.writes).toEqual([{ sportEventSlotId: 'event-slot-1', tiebreakerGameId: 'g-1', chosen: { at: NOW, byUserId: 'admin-1' } }]);
    expect(view).toMatchObject({ tiebreakerGameId: 'g-1', chosen: { at: NOW, byUserId: 'admin-1' }, editable: true });
  });

  it('refuses a slot the event does not cover, a game of another slot, a cancelled or moved game, and a change once either game has started, but takes a game with no start yet', async () => {
    const { service } = setup([
      slot({ games: [game('g-1', EARLY), game('g-off', EARLY, { status: MatchStatus.CANCELLED }), game('g-moved', EARLY, { moved: true }), game('g-none', null), game('g-past', PAST)] }),
      slot({ sportEventSlotId: 'locked', seasonSlotId: 'season-slot-2', tiebreakerGameId: 'g-past', games: [game('g-past', PAST), game('g-1', EARLY)] }),
    ]);
    const choose = (seasonSlotId: string, gameId: string) => service.chooseTiebreakerGame(EVENT_ID, seasonSlotId, gameId, 'admin-1');

    await expect(choose('season-slot-9', 'g-1')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(choose('season-slot-1', 'g-elsewhere')).rejects.toMatchObject({ code: 'TIEBREAKER_GAME_NOT_IN_SLOT', statusCode: 422 });
    for (const gameId of ['g-off', 'g-moved']) {
      await expect(choose('season-slot-1', gameId)).rejects.toMatchObject({ code: 'TIEBREAKER_GAME_NOT_ELIGIBLE', statusCode: 422 });
    }
    await expect(choose('season-slot-1', 'g-past')).rejects.toMatchObject({ code: 'TIEBREAKER_GAME_STARTED', statusCode: 409 });
    await expect(choose('season-slot-2', 'g-1')).rejects.toMatchObject({ code: 'TIEBREAKER_GAME_STARTED', statusCode: 409 });
    await expect(choose('season-slot-1', 'g-none')).resolves.toMatchObject({ tiebreakerGameId: 'g-none' });
  });

  it('refuses any change with SEASON_SLOT_LOCK_PASSED once the slot\'s lock has passed, though no game has started (#3078)', async () => {
    const { service, saved } = setup([slot({ tiebreakerGameId: 'g-2', locksAt: LOCK_PASSED })]);

    await expect(service.chooseTiebreakerGame(EVENT_ID, 'season-slot-1', 'g-1', 'admin-1')).rejects.toMatchObject({ code: 'SEASON_SLOT_LOCK_PASSED', statusCode: 409 });
    expect(saved).toEqual([]);
  });
});

describe('SlotTiebreakerService.listSlotTiebreakers, as the mapper sends it', () => {
  it('offers each game the rule could choose that has not started, while the slot\'s game has not started', async () => {
    const { service } = setup([slot({ tiebreakerGameId: 'g-2', games: [game('g-1', EARLY), game('g-2', LATE), game('g-past', PAST), game('g-off', EARLY, { status: MatchStatus.CANCELLED })] })]);

    const dto = expectDefined((await service.listSlotTiebreakers(EVENT_ID)).map(toSportEventSlotTiebreakerDto)[0]);

    expect(dto).toMatchObject({ seasonSlotId: 'season-slot-1', tiebreakerGameId: 'g-2', chosenAt: null, chosenByUserId: null, editable: true });
    expect(dto.games.map((each) => [each.id, each.choosable])).toEqual([['g-1', true], ['g-2', true], ['g-past', false], ['g-off', false]]);
    expect(dto.games[0]).toMatchObject({ scheduledDate: EARLY.toISOString(), sportEventRoundMatchId: 'match-g-1', gameNumber: 1, moved: false });
  });

  it('offers nothing once the slot\'s lock has passed, though no game has started (#3078)', async () => {
    const { service } = setup([slot({ tiebreakerGameId: 'g-2', locksAt: LOCK_PASSED })]);

    const dto = expectDefined((await service.listSlotTiebreakers(EVENT_ID)).map(toSportEventSlotTiebreakerDto)[0]);

    expect(dto.editable).toBe(false);
    expect(dto.games.map((each) => [each.id, each.choosable])).toEqual([['g-1', false], ['g-2', false]]);
  });

  it('offers nothing once the slot\'s game has started, and names who chose it and when', async () => {
    const { service } = setup([slot({ tiebreakerGameId: 'g-past', chosen: { at: PAST, byUserId: 'admin-1' }, games: [game('g-past', PAST), game('g-none', null)] })]);

    const dto = expectDefined((await service.listSlotTiebreakers(EVENT_ID)).map(toSportEventSlotTiebreakerDto)[0]);

    expect(dto).toMatchObject({ editable: false, chosenAt: PAST.toISOString(), chosenByUserId: 'admin-1' });
    expect(dto.games.map((each) => [each.choosable, each.scheduledDate])).toEqual([[false, PAST.toISOString()], [false, null]]);
  });
});
