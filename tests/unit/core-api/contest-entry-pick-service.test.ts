/**
 * ContestEntryPickService: what one locked pick change, one locked submit and one draw ask of the
 * pick writer port, in order, judged against a recording fake. The locks, the unique indexes and the
 * writes themselves are tested against Postgres in the writer's repository suite and the selection
 * integration suites.
 */
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { ContestEntryStatus, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import { RosterPickPool } from '@poolmaster/shared/db';
import type { ContestEntryPickWriter, EntrySlotUnderLock, LockedEntryPick, PickedFieldRowFacts } from '@poolmaster/shared/db';
import {
  ContestDrawAlreadyRunError,
  ContestDrawEntriesChangedError,
  ContestEntryPickContestMissingError,
  ContestEntryPickEntryMissingError,
  ContestEntryPickService,
} from '../../../packages/core-api/src/modules/contest-entry-picks/service';
import { fakeLogger } from '../../support/fake-logger';
import { contestLiveStandingsJob } from '../../support/live-standings-jobs';

const AT = new Date('2026-11-09T18:00:00.000Z');
const DRAWN_AT = new Date('2026-11-09T18:05:00.000Z');

const heldPick = { id: 'pick-old', sportEventParticipantId: 'sep-old', participantId: 'p-old', lineupSlot: 1 };
const draftEntry: EntrySlotUnderLock = { contestId: 'contest-1', slot: null, holdsSeasonTeamPicks: false };

/** A writer whose every call is recorded in `calls`, in order, by method name. */
function fakeWriter(options: {
  picks?: LockedEntryPick[];
  entry?: EntrySlotUnderLock | null;
  drawEntryIds?: string[] | null;
  draw?: () => Promise<{ drawnAt: Date } | 'alreadyDrawn'>;
} = {}) {
  const calls: string[] = [];
  const record = <Args extends unknown[], Result>(name: string, answer: (...args: Args) => Result) =>
    jest.fn((...args: Args) => {
      calls.push(name);
      return answer(...args);
    });
  const writer = {
    lockEntry: record('lockEntry', () => Promise.resolve()),
    findEntrySlot: record('findEntrySlot', () => Promise.resolve(options.entry === undefined ? draftEntry : options.entry)),
    removePick: record('removePick', () => Promise.resolve()),
    addMemberPick: record('addMemberPick', () => Promise.resolve('pick-new')),
    moveEntryStatus: record('moveEntryStatus', (_slot: unknown, move: { to: ContestEntryStatus }, at: Date): Promise<{ status: ContestEntryStatus; submittedAt: Date | null } | null> =>
      Promise.resolve({ status: move.to, submittedAt: move.to === ContestEntryStatus.SUBMITTED ? at : null })),
    lockContest: record('lockContest', () => Promise.resolve()),
    findDrawEntryIds: record('findDrawEntryIds', () => Promise.resolve(options.drawEntryIds === undefined ? ['entry-1', 'entry-2'] : options.drawEntryIds)),
    recordDraw: record('recordDraw', options.draw ?? (() => Promise.resolve({ drawnAt: DRAWN_AT }))),
    moveDealtEntries: record('moveDealtEntries', () => Promise.resolve()),
  } satisfies ContestEntryPickWriter;
  const reads = {
    rosterPicks: { findOfEntryInEvent: record('findOfEntryInEvent', (_entryId: string, _sportEventId: string, _pool: RosterPickPool, _held?: readonly PickedFieldRowFacts[]) => Promise.resolve(options.picks ?? [heldPick])) },
    seasonTeams: { findSeasonTeamIdsOf: record('findSeasonTeamIdsOf', (_seasonId: string, participantIds: readonly string[]) => Promise.resolve(new Map(participantIds.filter((id) => id !== 'p-unlisted').map((id) => [id, `season-team-of-${id}`])))) },
  };
  return { writer, reads, calls };
}

function serviceOver({ writer, reads }: Pick<ReturnType<typeof fakeWriter>, 'writer' | 'reads'>) {
  const logger = fakeLogger();
  return { service: new ContestEntryPickService(writer, reads, logger), logger };
}

describe('ContestEntryPickService.changeEntryPick', () => {
  it('refuses a field-row pick for an entry holding Season-team picks with ContestEntryPickKindMixedError before any write, a swap\'s removal included', async () => {
    const { writer, reads, calls } = fakeWriter({ entry: { ...draftEntry, holdsSeasonTeamPicks: true } });
    const { service } = serviceOver({ writer, reads });

    const failure = service.changeEntryPick({
      entryId: 'entry-1',
      sportEventId: 'event-1',
      sportLeagueSeasonId: 'season-1',
      contestSeasonSlotId: 'contest-slot-1',
      pool: RosterPickPool.EVENT_FIELD,
      at: AT,
      decide: () => ({ removePickId: 'pick-old', add: { sportEventParticipantId: 'sep-new', participantId: 'p-new', lineupSlot: 1 } }),
      settle: () => ContestEntryStatus.SUBMITTED,
    });

    await expect(failure).rejects.toMatchObject({ name: 'ContestEntryPickKindMixedError' });
    expect(calls).toEqual(['lockEntry', 'findEntrySlot', 'findOfEntryInEvent']);
  });

  it('swaps a pick under the entry\'s lock: removes the old one, adds the new one, submits the entry at the given time with its jobs, and logs the change', async () => {
    const { writer, reads, calls } = fakeWriter();
    const { service, logger } = serviceOver({ writer, reads });
    const settle = jest.fn(() => ContestEntryStatus.SUBMITTED);
    const jobs = [contestLiveStandingsJob('contest-1', TEST_JOB_START)];

    const result = await service.changeEntryPick({
      entryId: 'entry-1',
      sportEventId: 'event-1',
      sportLeagueSeasonId: 'season-1',
      contestSeasonSlotId: 'contest-slot-1',
      pool: RosterPickPool.EVENT_FIELD,
      at: AT,
      decide: () => ({ removePickId: 'pick-old', add: { sportEventParticipantId: 'sep-new', participantId: 'p-new', lineupSlot: 1 } }),
      settle,
      jobs,
    });

    expect(result).toEqual({ picksChanged: true, status: ContestEntryStatus.SUBMITTED, submittedAt: AT, statusChanged: true });
    // The lock comes first, and every read and write after it.
    expect(calls).toEqual(['lockEntry', 'findEntrySlot', 'findOfEntryInEvent', 'removePick', 'addMemberPick', 'moveEntryStatus']);
    expect(writer.findEntrySlot).toHaveBeenCalledWith('entry-1', 'contest-slot-1');
    expect(reads.rosterPicks.findOfEntryInEvent).toHaveBeenCalledWith('entry-1', 'event-1', RosterPickPool.EVENT_FIELD, []);
    expect(writer.removePick).toHaveBeenCalledWith({ pool: RosterPickPool.EVENT_FIELD, pickId: 'pick-old' });
    expect(writer.addMemberPick).toHaveBeenCalledWith({ pool: RosterPickPool.EVENT_FIELD, entryId: 'entry-1', pickedId: 'sep-new', lineupSlot: 1 });
    expect(settle).toHaveBeenCalledWith({
      picks: [{ id: 'pick-new', sportEventParticipantId: 'sep-new', participantId: 'p-new', lineupSlot: 1 }],
      status: ContestEntryStatus.DRAFT,
      picksChanged: true,
    });
    expect(writer.moveEntryStatus).toHaveBeenCalledWith(
      { contestEntryId: 'entry-1', contestId: 'contest-1', contestSeasonSlotId: 'contest-slot-1' },
      contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED),
      AT,
      jobs,
    );
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'contestEntryPick.change.success', data: { entryId: 'entry-1', contestId: 'contest-1', removedPickId: 'pick-old', addedSportEventParticipantId: 'sep-new' } },
      'Changed a contest entry pick',
    );
  });

  it('a removal alone removes the pick, adds none, logs the added pick as null, and an unchanged status writes no status', async () => {
    const submittedAt = new Date('2026-11-08T12:00:00.000Z');
    const { writer, reads } = fakeWriter({ entry: { ...draftEntry, slot: { status: ContestEntryStatus.SUBMITTED, submittedAt } } });
    const { service, logger } = serviceOver({ writer, reads });

    const result = await service.changeEntryPick({
      entryId: 'entry-1',
      sportEventId: 'event-1',
      sportLeagueSeasonId: 'season-1',
      contestSeasonSlotId: 'contest-slot-1',
      pool: RosterPickPool.EVENT_FIELD,
      at: AT,
      decide: () => ({ removePickId: 'pick-old', add: null }),
      settle: ({ status }) => status,
    });

    expect(result).toEqual({ picksChanged: true, status: ContestEntryStatus.SUBMITTED, submittedAt, statusChanged: false });
    expect(writer.addMemberPick).not.toHaveBeenCalled();
    expect(writer.moveEntryStatus).not.toHaveBeenCalled();
    expect(logger.info.mock.calls[0]?.[0]).toMatchObject({ data: { entryId: 'entry-1', contestId: 'contest-1', removedPickId: 'pick-old', addedSportEventParticipantId: null } });
  });

  it('when decide answers null nothing is written or logged, and a status settled back to DRAFT clears the submit time', async () => {
    const { writer, reads } = fakeWriter({ entry: { ...draftEntry, slot: { status: ContestEntryStatus.SUBMITTED, submittedAt: AT } } });
    const { service, logger } = serviceOver({ writer, reads });
    const decide = jest.fn(() => null);

    const result = await service.changeEntryPick({
      entryId: 'entry-1',
      sportEventId: 'event-1',
      sportLeagueSeasonId: 'season-1',
      contestSeasonSlotId: 'contest-slot-1',
      pool: RosterPickPool.EVENT_FIELD,
      at: AT,
      decide,
      settle: () => ContestEntryStatus.DRAFT,
    });

    expect(decide).toHaveBeenCalledWith([heldPick]);
    expect(result).toEqual({ picksChanged: false, status: ContestEntryStatus.DRAFT, submittedAt: null, statusChanged: true });
    expect(writer.removePick).not.toHaveBeenCalled();
    expect(writer.addMemberPick).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('an addition with no removal logs the removed pick as null', async () => {
    const { writer, reads } = fakeWriter({ picks: [] });
    const { service, logger } = serviceOver({ writer, reads });

    await service.changeEntryPick({
      entryId: 'entry-1',
      sportEventId: 'event-1',
      sportLeagueSeasonId: 'season-1',
      contestSeasonSlotId: 'contest-slot-1',
      pool: RosterPickPool.EVENT_FIELD,
      at: AT,
      decide: () => ({ removePickId: null, add: { sportEventParticipantId: 'sep-new', participantId: 'p-new', lineupSlot: 2 } }),
      settle: () => null,
    });

    expect(writer.removePick).not.toHaveBeenCalled();
    expect(logger.info.mock.calls[0]?.[0]).toMatchObject({ data: { removedPickId: null, addedSportEventParticipantId: 'sep-new' } });
  });

  it('stores a whole-Season contest\'s pick as the chosen row\'s team in the event\'s Season, and throws, adding nothing, for a team the Season does not list', async () => {
    const { writer, reads } = fakeWriter({ picks: [] });
    const { service } = serviceOver({ writer, reads });
    const picking = (participantId: string) => service.changeEntryPick({
      entryId: 'entry-1', sportEventId: 'event-1', sportLeagueSeasonId: 'season-1', contestSeasonSlotId: 'contest-slot-1', pool: RosterPickPool.SEASON_TEAMS, at: AT,
      decide: () => ({ removePickId: null, add: { sportEventParticipantId: 'sep-new', participantId, lineupSlot: 1 } }), settle: () => null,
    });

    await picking('p-new');
    expect(reads.seasonTeams.findSeasonTeamIdsOf).toHaveBeenCalledWith('season-1', ['p-new']);
    expect(writer.addMemberPick).toHaveBeenCalledWith({ pool: RosterPickPool.SEASON_TEAMS, entryId: 'entry-1', pickedId: 'season-team-of-p-new', lineupSlot: 1 });

    await expect(picking('p-unlisted')).rejects.toThrow('SportEventParticipant sep-new\'s team has no Season team row');
    expect(writer.addMemberPick).toHaveBeenCalledTimes(1);
  });

  it('refuses with ContestEntryPickEntryMissingError when the entry is gone, writing nothing', async () => {
    const { writer, reads } = fakeWriter({ entry: null });
    const { service } = serviceOver({ writer, reads });

    await expect(service.changeEntryPick({ entryId: 'entry-gone', sportEventId: 'event-1', sportLeagueSeasonId: 'season-1', contestSeasonSlotId: 'contest-slot-1', pool: RosterPickPool.EVENT_FIELD, at: AT, decide: () => null, settle: () => null }))
      .rejects.toBeInstanceOf(ContestEntryPickEntryMissingError);
    expect(writer.removePick).not.toHaveBeenCalled();
  });

  it('refuses with an error when the status move loses, though the entry is locked and its status read under the lock', async () => {
    const { writer, reads } = fakeWriter();
    writer.moveEntryStatus.mockResolvedValueOnce(null);
    const { service } = serviceOver({ writer, reads });

    await expect(service.changeEntryPick({ entryId: 'entry-1', sportEventId: 'event-1', sportLeagueSeasonId: 'season-1', contestSeasonSlotId: 'contest-slot-1', pool: RosterPickPool.EVENT_FIELD, at: AT, decide: () => null, settle: () => ContestEntryStatus.SUBMITTED }))
      .rejects.toThrow('Entry entry-1 is not in a status its move to SUBMITTED starts from.');
  });
});

describe('ContestEntryPickService.settleEntryEvent', () => {
  it('reads an entry with no row for the slot as DRAFT, and a submit stamps it SUBMITTED at the given time without changing picks', async () => {
    const { writer, reads, calls } = fakeWriter();
    const { service } = serviceOver({ writer, reads });
    const settle = jest.fn(() => ContestEntryStatus.SUBMITTED);
    const field = [{ id: 'sep-a', sportEventId: 'event-1', participantId: 'p-a' }];

    const result = await service.settleEntryEvent({ entryId: 'entry-1', sportEventId: 'event-1', contestSeasonSlotId: 'contest-slot-1', pool: RosterPickPool.EVENT_FIELD, field, at: AT, settle });

    expect(reads.rosterPicks.findOfEntryInEvent).toHaveBeenCalledWith('entry-1', 'event-1', RosterPickPool.EVENT_FIELD, field);
    expect(settle).toHaveBeenCalledWith({ picks: [heldPick], status: ContestEntryStatus.DRAFT });
    expect(result).toEqual({ picksChanged: false, status: ContestEntryStatus.SUBMITTED, submittedAt: AT, statusChanged: true });
    expect(calls).toEqual(['lockEntry', 'findEntrySlot', 'findOfEntryInEvent', 'moveEntryStatus']);
  });
});

describe('ContestEntryPickService.recordDraw', () => {
  const input = {
    contestId: 'contest-1',
    seed: 'seed-1',
    fieldOrder: ['sep-a', 'sep-b', 'sep-c', 'sep-d'],
    entryOrder: ['entry-1', 'entry-2'],
    drawnByUserId: 'user-1',
    pool: RosterPickPool.EVENT_FIELD,
    receiptsContestSeasonSlotId: 'covered-slot-1',
    entries: [
      { entryId: 'entry-1', dealtIds: ['sep-a', 'sep-c'] },
      { entryId: 'entry-2', dealtIds: ['sep-b', 'sep-d'] },
    ],
  };

  it('under the contest\'s lock writes the draw owing receipts on the dealt slot, deals each pick its round as lineup slot and its place in the deal as pick sequence, submits every entry at the draw time and logs it', async () => {
    const { writer, reads, calls } = fakeWriter();
    const { service, logger } = serviceOver({ writer, reads });

    await expect(service.recordDraw(input)).resolves.toEqual({ drawnAt: DRAWN_AT });

    expect(calls).toEqual(['lockContest', 'findDrawEntryIds', 'recordDraw', 'moveDealtEntries']);
    expect(writer.recordDraw).toHaveBeenCalledWith({
      contestId: 'contest-1',
      seed: 'seed-1',
      fieldOrder: ['sep-a', 'sep-b', 'sep-c', 'sep-d'],
      entryOrder: ['entry-1', 'entry-2'],
      drawnByUserId: 'user-1',
      receiptsPendingContestSeasonSlotId: 'covered-slot-1',
      pool: RosterPickPool.EVENT_FIELD,
      picks: [
        { entryId: 'entry-1', dealtId: 'sep-a', lineupSlot: 1, pickSequence: 1 },
        { entryId: 'entry-1', dealtId: 'sep-c', lineupSlot: 2, pickSequence: 3 },
        { entryId: 'entry-2', dealtId: 'sep-b', lineupSlot: 1, pickSequence: 2 },
        { entryId: 'entry-2', dealtId: 'sep-d', lineupSlot: 2, pickSequence: 4 },
      ],
    });
    expect(writer.moveDealtEntries).toHaveBeenCalledWith(['entry-1', 'entry-2'], contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), DRAWN_AT, []);
    expect(logger.info).toHaveBeenCalledWith(
      { action: 'contestEntryPick.recordDraw.success', data: { contestId: 'contest-1', entryCount: 2, fieldSize: 4 } },
      'Recorded a random draw and its dealt picks',
    );
  });

  it('refuses with ContestEntryPickContestMissingError when the contest is gone', async () => {
    const { writer, reads } = fakeWriter({ drawEntryIds: null });
    const { service } = serviceOver({ writer, reads });

    await expect(service.recordDraw(input)).rejects.toBeInstanceOf(ContestEntryPickContestMissingError);
    expect(writer.recordDraw).not.toHaveBeenCalled();
  });

  it('refuses with ContestDrawEntriesChangedError, writing no draw, when an entry joined after the deal', async () => {
    const { writer, reads } = fakeWriter({ drawEntryIds: ['entry-1', 'entry-2', 'entry-3'] });
    const { service } = serviceOver({ writer, reads });

    await expect(service.recordDraw(input)).rejects.toBeInstanceOf(ContestDrawEntriesChangedError);
    expect(writer.recordDraw).not.toHaveBeenCalled();
  });

  it('refuses with ContestDrawEntriesChangedError when the same number of entries is there but one was swapped for another', async () => {
    const { writer, reads } = fakeWriter({ drawEntryIds: ['entry-1', 'entry-9'] });
    const { service } = serviceOver({ writer, reads });

    await expect(service.recordDraw(input)).rejects.toBeInstanceOf(ContestDrawEntriesChangedError);
  });

  it('answers ContestDrawAlreadyRunError, submitting no entry, when the contest\'s draw row already exists', async () => {
    const { writer, reads } = fakeWriter({ draw: () => Promise.resolve('alreadyDrawn') });
    const { service } = serviceOver({ writer, reads });

    await expect(service.recordDraw(input)).rejects.toBeInstanceOf(ContestDrawAlreadyRunError);
    expect(writer.moveDealtEntries).not.toHaveBeenCalled();
  });

  it('passes any other draw failure through unchanged', async () => {
    const outage = new Error('connection reset');
    const { writer, reads } = fakeWriter({ draw: () => Promise.reject(outage) });
    const { service } = serviceOver({ writer, reads });

    await expect(service.recordDraw(input)).rejects.toBe(outage);
  });
});
