/**
 * Settlement of a contest of several events (#713): each event's standings freeze when that
 * event completes, and only the last event's completion settles the contest itself, with each
 * entry's total the sum of its frozen event scores.
 */
import { sportPlay } from '../../support/sport-play';
import type {
  ContestEntrySlotStandingRepository,
  ContestEntrySlotStandingResult,
  ContestEntryRepository,
  ContestEntryStandingRepository,
  ContestEntryStandingResult,
  ContestEntryWithSquad,
  ContestRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import {
  ContestStatus,
  SelectionType,
  Sport,
  SportEventStatus,
  parseContestScoringSettings,
  type BackgroundJobRequest,
  type Contest,
  type SportEvent,
} from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { LeaderboardRebuildSubject, rebuildLeaderboardsJob } from '../../../packages/core-api/src/modules/contests/leaderboard-rebuild-job-requests';
import { buildContest, buildCoveredSlot } from '../../factories';
import {
  fakeContestConfigurationRepo,
  fakeContestEntryPickRepo,
  fakeContestEntryRepo,
  fakeContestEntryStandingRepo,
  fakeContestRepo,
  fakeParticipantContestScoringRuleRepo,
  fakeSportEventRepo,
  fakeSquaresRepo,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { testDomainEvents } from '../../support/domain-events';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { inMemoryBackgroundJobs, testCurrentJobStart } from '../../support/in-memory-background-jobs';

const MASTERS = 'event-masters';
const PGA = 'event-pga';
/** Each major's one covered slot; a roster entry's row sits on the first (#2016). */
const COVERED_SLOTS = [MASTERS, PGA].map((sportEventId) => buildCoveredSlot({ seasonSlotId: `season-slot-${sportEventId}`, sportEventId }));
const MASTERS_ENTRY_SLOT = `contest-slot-season-slot-${MASTERS}`;
/** Each event's one covered slot, where its standings are kept. */
const slotOfEvent = (sportEventId: string) => `contest-slot-season-slot-${sportEventId}`;
const T = new Date('2026-05-31T22:00:00.000Z');

/** One golfer's completed event, as the field read publishes it; only the to-par total is scored. */
function golfer(sportEventParticipantId: string, eventScoreToPar: number) {
  return {
    entry: { id: sportEventParticipantId, participantId: `participant-${sportEventParticipantId}`, isActive: true },
    participant: { id: `participant-${sportEventParticipantId}`, name: `Golfer ${sportEventParticipantId}` },
    valuation: null,
    standing: golfStanding({ sportEventParticipantId, status: 'COMPLETE', asOf: T, scoreToPar: eventScoreToPar, total: 288 + eventScoreToPar }),
    // Four par-72 rounds, the event's to-par all in the first.
    fieldResults: [1, 2, 3, 4].map((roundNumber) => golfRound({
      roundNumber, strokes: 72 + (roundNumber === 1 ? eventScoreToPar : 0), scoreToPar: roundNumber === 1 ? eventScoreToPar : 0,
    })),
    matches: [],
    affiliatedWithSportLeague: true,
  };
}

function pick(id: string, entryId: string, sportEventId: string, sportEventParticipantId: string) {
  return { id, entryId, sportEventId, sportEventParticipantId, pickedAt: new Date('2026-04-01T12:00:00.000Z'), slot: undefined };
}

function entry(id: string, entryNumber: number, submitted: readonly string[]): ContestEntryWithSquad {
  return {
    id,
    contestId: 'majors',
    squadId: `squad-${id}`,
    squadName: `Squad ${id}`,
    entryNumber,
    name: `Entry ${id}`,
    // A roster entry keeps one row, on the contest's first covered slot, the Masters' (#2016).
    slots: [{ contestSeasonSlotId: MASTERS_ENTRY_SLOT, status: submitted.length > 0 ? 'SUBMITTED' as const : 'DRAFT' as const }],
    createdAt: T,
    updatedAt: T,
  };
}

/**
 * A two-major contest: entry A leads the Masters (-6 against -1) and entry B wins the PGA (-8
 * against +2), so B wins the contest on the sum (-9 against -4). One counted golfer per event.
 */
function world({
  configJson = { selectionType: 'TIERED', picksPerTier: 1, countedScores: 1 },
  scoringRules = [parseContestScoringSettings('GOLF_RELATIVE_TO_PAR_TOTAL', { unplayedRoundToPar: 8 })],
  contestCount = 1,
  selectionType,
  configurationReadFails = false,
  coveredSlots = COVERED_SLOTS,
}: {
  configJson?: Record<string, unknown>;
  scoringRules?: ReturnType<typeof parseContestScoringSettings>[];
  contestCount?: number;
  selectionType?: SelectionType;
  configurationReadFails?: boolean;
  coveredSlots?: typeof COVERED_SLOTS;
} = {}) {
  // Each major is four rounds of par 72, the par read off the golfers' finished rounds.
  const course = { roundCount: 4, slotDefinitions: [] as SportEvent['slotDefinitions'] };
  const events = new Map<string, SportEvent>([
    [MASTERS, { id: MASTERS, sport: Sport.GOLF, ...sportPlay(Sport.GOLF), status: SportEventStatus.SCHEDULED, startDate: new Date('2026-04-09T12:00:00.000Z'), ...course } as SportEvent],
    [PGA, { id: PGA, sport: Sport.GOLF, ...sportPlay(Sport.GOLF), status: SportEventStatus.SCHEDULED, startDate: new Date('2026-05-14T12:00:00.000Z'), ...course } as SportEvent],
  ]);
  // `majors`, and for `contestCount` above 1 more contests on the same majors, played alike.
  const contests = new Map<string, Contest>(Array.from({ length: contestCount }, (_, index) => {
    const id = index === 0 ? 'majors' : `majors-${index + 1}`;
    return [id, buildContest({ id, sportEventIds: [MASTERS, PGA], coveredSlots, status: ContestStatus.ACTIVE, ...(selectionType && { selectionType }) })];
  }));
  const contestOf = (id: string) => {
    const found = contests.get(id);
    if (!found) throw new Error(`No contest ${id}`);
    return found;
  };
  const fields = new Map([
    [MASTERS, [golfer('sep-m1', -6), golfer('sep-m2', -1)]],
    [PGA, [golfer('sep-p1', 2), golfer('sep-p2', -8)]],
  ]);
  const entries = [entry('entry-a', 1, [MASTERS, PGA]), entry('entry-b', 2, [MASTERS, PGA])];
  const picks = [
    pick('pick-a-m', 'entry-a', MASTERS, 'sep-m1'),
    pick('pick-a-p', 'entry-a', PGA, 'sep-p1'),
    pick('pick-b-m', 'entry-b', MASTERS, 'sep-m2'),
    pick('pick-b-p', 'entry-b', PGA, 'sep-p2'),
  ];
  const slotStandings: ContestEntrySlotStandingResult[] = [];
  const standings: ContestEntryStandingResult[] = [];
  // What the championship was handed at each recording, with the places frozen by then.
  const recorded: Array<{ contestId: string; settledAt: Date; positions: Array<number | null | undefined>; statusThen: ContestStatus; ranked: ReadonlyArray<{ squadId: string; position: number }> }> = [];
  const championship = {
    failNext: false,
    beforeRecord: null as null | (() => void),
    recordContest: async (recording: Contest, settledAt: Date, ranked: ReadonlyArray<{ squadId: string; position: number }>) => {
      championship.beforeRecord?.();
      if (championship.failNext) {
        championship.failNext = false;
        throw new Error('championship write failed');
      }
      recorded.push({ contestId: recording.id, settledAt, positions: standings.map((row) => row.position), statusThen: contestOf(recording.id).status, ranked });
      return standings.length;
    },
  };

  const settledReads = mockFn<ContestEntrySlotStandingRepository['findSlotsSettled']>(async (slots) =>
    new Set(slotStandings
      .filter((row) => slots.some((slot) => slot.contestId === row.contestId && slot.contestSeasonSlotId === row.contestSeasonSlotId))
      .map((row) => row.contestSeasonSlotId)));

  const eventStandingWrites = mockFn<ContestEntrySlotStandingRepository['upsertMany']>(async (_contestId, writes) => {
    for (const write of writes) {
      const at = slotStandings.findIndex((row) =>
        row.contestEntryId === write.contestEntryId && row.contestSeasonSlotId === write.contestSeasonSlotId);
      const row = { id: `slot-standing-${write.contestEntryId}-${write.contestSeasonSlotId}`, ...write };
      if (at >= 0) slotStandings[at] = row;
      else slotStandings.push(row);
    }
  });
  const standingWrites = mockFn<ContestEntryStandingRepository['upsertMany']>(async (_contestId, writes) => {
    for (const write of writes) {
      const at = standings.findIndex((row) => row.contestEntryId === write.contestEntryId);
      const row = { id: `standing-${write.contestEntryId}`, ...write };
      if (at >= 0) standings[at] = row;
      else standings.push(row);
    }
  });

  const queue = new BackgroundJobQueue({ jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const wakes = jest.spyOn(queue, 'queued');
  /** Each contest move and the jobs written with it. */
  const moves: Array<{ contestId: string; to: ContestStatus; jobs: readonly BackgroundJobRequest[] }> = [];
  const service = new ContestSettlementService({
    domainEvents: testDomainEvents({ queue }),
    squares: fakeSquaresRepo(),
    championship,
    sportEvents: fakeSportEventRepo({
      findById: mockFn<SportEventRepository['findById']>(async (id) => events.get(id) ?? null),
      findByIds: mockFn<SportEventRepository['findByIds']>(async (ids) => ids.flatMap((id) => events.get(id) ?? [])),
    }),
    contests: fakeContestRepo({
      findBySportEvent: mockFn<ContestRepository['findBySportEvent']>(async (sportEventId, filter) =>
        [...contests.values()].filter((contest) => contest.sportEventIds.includes(sportEventId) && !filter?.excludeStatuses?.includes(contest.status))),
      transitionStatus: mockFn<ContestRepository['transitionStatus']>(async (id, transition) => {
        const contest = contestOf(id);
        if (!transition.from.includes(contest.status)) return false;
        contests.set(id, { ...contest, status: transition.to });
        moves.push({ contestId: id, to: transition.to, jobs: transition.jobs?.([id]) ?? [] });
        return true;
      }),
    }),
    configurations: fakeContestConfigurationRepo({
      findByContest: configurationReadFails ? jest.fn().mockRejectedValue(new Error('database unavailable')) : jest.fn().mockResolvedValue({
        id: 'config-majors',
        contestId: 'majors',
        selectionType: 'TIERED',
        configJson,
        createdAt: T,
        updatedAt: T,
      }),
    }),
    scoringRules: fakeParticipantContestScoringRuleRepo({
      findByContestConfiguration: jest.fn().mockResolvedValue(scoringRules.map((scoring, index) => ({
        id: `rule-${index + 1}`,
        contestConfigurationId: 'config-majors',
        sortOrder: index + 1,
        active: true,
        scoring,
        createdAt: T,
        updatedAt: T,
      }))),
    }),
    entries: fakeContestEntryRepo({
      findByContestWithSquad: mockFn<ContestEntryRepository['findByContestWithSquad']>(async (_contestId, options) =>
        entries.filter((row) => options?.submittedFor === undefined
          || row.slots.some((slot) => slot.contestSeasonSlotId === options.submittedFor && slot.status === 'SUBMITTED'))),
    }),
    picks: fakeContestEntryPickRepo({
      findByEntriesAndEvents: jest.fn().mockImplementation(async (entryIds: readonly string[], sportEventIds: readonly string[]) =>
        picks.filter((row) => entryIds.includes(row.entryId) && sportEventIds.includes(row.sportEventId))),
    }),
    eventParticipants: {
      listEventParticipants: jest.fn().mockImplementation(async (sportEventId: string) => fields.get(sportEventId) ?? []),
    },
    // Golf contests pick no games; a bracket contest's settlement is in bracket-standings.test.ts.
    predictions: { findByEntriesAndEvent: jest.fn().mockResolvedValue([]), findByEntriesAndEvents: jest.fn().mockResolvedValue([]) },
    matches: { findBySportEvent: jest.fn().mockResolvedValue([]), findBySportEvents: jest.fn().mockResolvedValue([]) },
    slotStandings: {
      findByContest: async (contestId) => slotStandings.filter((row) => row.contestId === contestId),
      findByContests: async (contestIds) => slotStandings.filter((row) => contestIds.includes(row.contestId)),
      findSlotsSettled: settledReads,
      upsertMany: eventStandingWrites,
    },
    standings: fakeContestEntryStandingRepo({
      findByContest: async (contestId) => standings.filter((row) => row.contestId === contestId),
      upsertMany: standingWrites,
    }),
  });

  return {
    service,
    events,
    contests,
    queue,
    wakes,
    moves,
    settledReads,
    eventStandingWrites,
    standingWrites,
    fields,
    slotStandings,
    standings,
    entries,
    recorded,
    championship,
    contest: () => contestOf('majors'),
    complete: (sportEventId: string) => {
      const event = events.get(sportEventId);
      if (event) events.set(sportEventId, { ...event, status: SportEventStatus.COMPLETED });
    },
    cancel: (sportEventId: string) => {
      const event = events.get(sportEventId);
      if (event) events.set(sportEventId, { ...event, status: SportEventStatus.CANCELLED });
    },
  };
}

const eventRows = (rows: readonly ContestEntrySlotStandingResult[], sportEventId: string) =>
  rows.filter((row) => row.contestSeasonSlotId === slotOfEvent(sportEventId))
    .map((row) => [row.contestEntryId, row.totalScore, row.position]);

describe('ContestSettlementService — a contest of two events (#713)', () => {
  it('freezes only the first event\'s standings when it completes, writing no contest total and leaving the contest ACTIVE', async () => {
    const w = world();
    w.complete(MASTERS);

    const summary = await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });

    expect(eventRows(w.slotStandings, MASTERS)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(eventRows(w.slotStandings, PGA)).toEqual([]);
    expect(w.standings).toEqual([]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
    expect(summary).toMatchObject({ contestsSettled: 1, contestsCompleted: 0, standingsUpserted: 0 });
  });

  it('settles the contest when its last event completes: that event\'s standings, totals summed over both events, and COMPLETED', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    w.complete(PGA);

    const summary = await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(eventRows(w.slotStandings, PGA)).toEqual([['entry-b', -8, 1], ['entry-a', 2, 2]]);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position, row.scoredPickCount]))
      .toEqual([['entry-b', -9, 1, 2], ['entry-a', -4, 2, 2]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(summary).toMatchObject({ contestsSettled: 1, contestsCompleted: 1, standingsUpserted: 2 });
  });

  it('writes the settled event\'s board rebuild with each contest\'s frozen standings, one job keyed for the event however many contests settle, and wakes the runner once after', async () => {
    const w = world({ contestCount: 3 });
    w.complete(MASTERS);

    const summary = await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });

    expect(summary.contestsSettled).toBe(3);
    const rebuild = rebuildLeaderboardsJob(w.queue, LeaderboardRebuildSubject.EVENT, MASTERS);
    expect(w.eventStandingWrites).toHaveBeenCalledTimes(3);
    expect(w.eventStandingWrites.mock.calls.map(([, , jobs]) => jobs)).toEqual([[rebuild], [rebuild], [rebuild]]);
    expect(w.wakes).toHaveBeenCalledTimes(1);
  });

  it('writes no rebuild and wakes nothing when it settles nothing, as for an event that has not completed (#1435)', async () => {
    const w = world();

    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });

    expect(w.eventStandingWrites).not.toHaveBeenCalled();
    expect(w.wakes).not.toHaveBeenCalled();
  });

  it('hands the contest to the league championship as it goes final, after its places are frozen and before it is COMPLETED', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    expect(w.recorded).toEqual([]);
    w.complete(PGA);

    await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(w.recorded).toEqual([{
      contestId: 'majors', settledAt: T, positions: [1, 2], statusThen: ContestStatus.ACTIVE,
      ranked: [{ squadId: 'squad-entry-b', position: 1 }, { squadId: 'squad-entry-a', position: 2 }],
    }]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
  });

  it('leaves the contest ACTIVE when its championship finishes cannot be written, so settling the event again completes it', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    w.complete(PGA);
    w.championship.failNext = true;

    await expect(w.service.settleFinishedSportEvent(PGA, { completedAt: T })).rejects.toThrow('championship write failed');
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);

    await w.service.settleFinishedSportEvent(PGA, { completedAt: T });
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(w.recorded.map((row) => row.contestId)).toEqual(['majors']);
  });

  it('writes the last event\'s standings and the contest totals as one write each for the whole contest, after one read of whether the event had settled', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    w.complete(PGA);
    w.settledReads.mockClear();
    w.eventStandingWrites.mockClear();

    await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(w.settledReads.mock.calls).toEqual([[[{ contestId: 'majors', contestSeasonSlotId: slotOfEvent(PGA) }]]]);
    expect(w.eventStandingWrites.mock.calls.map(([contestId, writes]) => [contestId, writes.length])).toEqual([['majors', 2]]);
    expect(w.standingWrites.mock.calls.map(([contestId, writes]) => [contestId, writes.map((write) => write.contestEntryId)]))
      .toEqual([['majors', ['entry-b', 'entry-a']]]);
  });

  it('does not rewrite an event\'s frozen standings when that event is settled again while the contest is still live', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    // A late score correction arrives for the Masters after it settled.
    w.fields.set(MASTERS, [golfer('sep-m1', 4), golfer('sep-m2', -1)]);

    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });

    expect(eventRows(w.slotStandings, MASTERS)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it('settles nothing for an event that has not completed', async () => {
    const w = world();

    const summary = await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });

    expect(summary).toMatchObject({ contestsSettled: 0, contestsCompleted: 0 });
    expect(w.slotStandings).toEqual([]);
  });
});

describe('ContestSettlementService — a contest that covers no slot of the event (#2016)', () => {
  it('refuses to settle, writing no standings, when a contest on the event covers none of its slots, since its standings there would have no slot to sit on', async () => {
    const subject = world({ coveredSlots: COVERED_SLOTS.filter((slot) => slot.sportEventId === MASTERS) });
    subject.complete(PGA);

    await expect(subject.service.settleFinishedSportEvent(PGA)).rejects.toThrow('covers no slot of event');

    expect([subject.slotStandings, subject.standings]).toEqual([[], []]);
    expect(subject.contest().status).toBe(ContestStatus.ACTIVE);
  });
});

describe('ContestSettlementService — a contest it cannot score', () => {
  // Settling under a guessed rule would pay the wrong entries, so each case skips the contest:
  // no standings, and the contest stays live to be settled again once its configuration is fixed.
  it.each([
    ['no counting rule (countedScores missing)', { configJson: { selectionType: 'TIERED', picksPerTier: 1 } }],
    ['no participant scoring rule', { scoringRules: [] }],
    ['a scoring rule whose settings are invalid for its definition', { scoringRules: [parseContestScoringSettings('KNOCKOUT_ROUND_POINTS', { roundValues: 'not a table' })] }],
  ])('skips a contest with %s: no event or contest standings are written and it stays ACTIVE', async (_case, options) => {
    const subject = world(options);
    subject.complete(MASTERS);
    subject.complete(PGA);

    const summary = await subject.service.settleFinishedSportEvent(PGA);

    expect(summary).toEqual({ sportEventId: PGA, contestsSettled: 0, contestsCompleted: 0, standingsUpserted: 0 });
    expect([subject.slotStandings, subject.standings]).toEqual([[], []]);
    expect(subject.contest().status).toBe(ContestStatus.ACTIVE);
  });
});

describe('ContestSettlementService — a cancelled event counts for nothing (#743)', () => {
  it('completes the contest on its played event when its last event is cancelled, writing no standings for the cancelled one', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    w.cancel(PGA);

    const summary = await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(eventRows(w.slotStandings, PGA)).toEqual([]);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position]))
      .toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(summary).toMatchObject({ contestsSettled: 1, contestsCompleted: 1, standingsUpserted: 2 });
  });

  it('keeps the contest ACTIVE when its first event is cancelled, then settles it on the second event alone', async () => {
    const w = world();
    w.cancel(MASTERS);

    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });

    expect(w.slotStandings).toEqual([]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);

    w.complete(PGA);
    await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position]))
      .toEqual([['entry-b', -8, 1], ['entry-a', 2, 2]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
  });

  it('completes a contest whose every event is cancelled, with no standings at all', async () => {
    const w = world();
    w.cancel(MASTERS);
    w.cancel(PGA);

    const summary = await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(w.slotStandings).toEqual([]);
    expect(w.standings).toEqual([]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(summary).toMatchObject({ contestsCompleted: 1, standingsUpserted: 0 });
  });

  it('writes the contest\'s board rebuild with its move to COMPLETED though no standings were written, so its board does not stay Live', async () => {
    const w = world();
    w.cancel(MASTERS);
    w.cancel(PGA);

    await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(w.eventStandingWrites).not.toHaveBeenCalled();
    expect(w.moves.map(({ contestId, to }) => [contestId, to])).toEqual([['majors', ContestStatus.COMPLETED]]);
    expect(w.moves[0]?.jobs).toContainEqual(rebuildLeaderboardsJob(w.queue, LeaderboardRebuildSubject.CONTEST, 'majors'));
  });
});

describe('ContestSettlementService — edge cases', () => {
  it('settles from the event the caller has just written rather than reading it again', async () => {
    const w = world();
    const written = { ...(w.events.get(MASTERS) as SportEvent), status: SportEventStatus.COMPLETED };

    const summary = await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T, sportEvent: written });

    expect(summary.contestsSettled).toBe(1);
    expect(eventRows(w.slotStandings, MASTERS)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
  });

  it('counts no completion when another settle completed the contest first, though it writes the totals', async () => {
    const w = world();
    w.complete(MASTERS);
    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: T });
    w.complete(PGA);
    w.championship.beforeRecord = () => w.contests.set('majors', { ...w.contest(), status: ContestStatus.COMPLETED });

    const summary = await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(summary).toMatchObject({ contestsSettled: 1, contestsCompleted: 0, standingsUpserted: 2 });
  });

  it('stamps an event\'s standings with the settle time when no golfer in the field carries one', async () => {
    const w = world();
    const settleAt = new Date('2026-04-13T01:00:00.000Z');
    for (const [eventId, field] of w.fields) {
      w.fields.set(eventId, field.map((row) => ({ ...row, standing: { ...row.standing, asOf: null } })));
    }
    w.complete(MASTERS);

    await w.service.settleFinishedSportEvent(MASTERS, { completedAt: settleAt });

    expect(w.slotStandings.map((row) => row.asOf)).toEqual([settleAt, settleAt]);
  });

  it('settles nothing for a game whose event is not found, or a game it cannot find on the event', async () => {
    const w = world();

    await expect(w.service.settleFinishedGame('no-such-event', 'match-1')).resolves.toBe(0);
    await expect(w.service.settleFinishedGame(MASTERS, 'no-such-match')).resolves.toBe(0);
  });

  it.each([SelectionType.BRACKET, SelectionType.PICK_EM])('fails the settlement of a %s contest when its rules cannot be read, rather than skipping it as unscorable', async (selectionType) => {
    const w = world({ selectionType, configurationReadFails: true });
    w.complete(MASTERS);

    await expect(w.service.settleFinishedSportEvent(MASTERS, { completedAt: T })).rejects.toThrow('database unavailable');
  });

  it.each([SelectionType.BRACKET, SelectionType.SQUARES])('counts a %s contest settled but not completed when another settle completed it first', async (selectionType) => {
    const w = world({ selectionType });
    w.cancel(MASTERS);
    w.cancel(PGA);
    w.championship.beforeRecord = () => w.contests.set('majors', { ...w.contest(), status: ContestStatus.COMPLETED });

    const summary = await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(summary).toMatchObject({ contestsSettled: 1, contestsCompleted: 0 });
  });

  it('hands the championship only the entries the final standings place', async () => {
    const w = world({ selectionType: SelectionType.BRACKET });
    w.standings.push(
      { id: 'standing-entry-a', contestId: 'majors', contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 1, totalScore: 10, asOf: T, settledAt: T },
      { id: 'standing-entry-b', contestId: 'majors', contestEntryId: 'entry-b', position: null, displayPosition: null, scoredPickCount: 0, totalScore: null, asOf: T, settledAt: T },
    );
    w.cancel(PGA);

    await w.service.settleFinishedSportEvent(PGA, { completedAt: T });

    expect(w.recorded.at(-1)?.ranked).toEqual([{ squadId: 'squad-entry-a', position: 1 }]);
  });
});
