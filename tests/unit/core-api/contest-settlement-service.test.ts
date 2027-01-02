/**
 * Settlement of a contest by its covered slots (18.A): a field contest on one golf event settles
 * once its last covered slot is COMPLETED or CANCELLED, freezing its standings on its one entry
 * slot, ranking its totals and completing it. A cancelled slot counts for nothing (#743).
 */
import { gameReadersOver, inMemoryMatchReads } from '../../support/in-memory-match-reads';
import { sumSlotStandingsByEntry } from '../../support/slot-totals';
import type { FinalBoxScoreWait } from '../../../packages/core-api/src/modules/ingestion/stats/final-box-score-wait';
import { NO_FINAL_BOX_SCORE_WAIT } from '../../support/final-box-score-wait';
import { sportEventSlots, sportPlay } from '../../support/sport-play';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { bracketRoundSlots } from '../../support/round-slots';
import type {
  EventSlotPlay,
  ContestEntrySlotStandingRepository,
  ContestEntrySlotStandingResult,
  ContestEntryRepository,
  ContestEntryStandingRepository,
  ContestEntryStandingResult,
  ContestEntryWithSquad,
  ContestRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import { RosterPickPool } from '@poolmaster/shared/db';
import {
  JobStartedAs, LeagueStatus,
  GameSideStatus,
  MatchEnding,
  MatchStatus,
  RosterPickResult,
  ContestStatus,
  ContestType,
  PickEmMode,
  Sport,
  SeasonSlotStatus,
  SportEventStatus,
  type BackgroundJobRequest,
  type Contest,
  type ContestCoveredSlot,
  type ContestScoring,
  BackgroundJobType,
  markSlotsAfterEnd,
  slotsDueOf,
  TiebreakerKind,
  type ContestTiebreaker,
} from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { ContestSettlementService } from '../../../packages/core-api/src/modules/contests/contest-settlement-service';
import { buildContest, buildCoveredSlot } from '../../factories';
import {
  fakeContestConfigurationRepo,
  fakeRosterPicks,
  fakeContestEntryRepo,
  fakeContestEntrySlotStandingRepo,
  fakeContestEntryStandingRepo,
  fakeContestRepo,
  fakeSportEventRepo,
  fakeSquaresRepo,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { testDomainEvents } from '../../support/domain-events';
import { NO_BRACKET_SEATS } from '../../support/no-bracket-seats';
import { NO_POLLS } from '../../support/week-polls';
import { golfRound, golfStanding } from '../../support/golf-rounds';
import { CORRECT_PICK_SCORING, DOUBLING_KNOCKOUT_SCORING, PICK_EM_SCORING, TEST_SCORING } from '../../support/scoring-fixtures';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import type { WholeSportEvent } from '../../support/sport-event-reads';
import type { CompositeTotal } from '../../../packages/core-api/src/modules/player-scores/composite-totals-reader';

const MASTERS = 'event-masters';
/** The Masters' one covered slot, which is also the contest's one entry slot (#2016). */
const TOURNAMENT = buildCoveredSlot({ seasonSlotId: 'season-slot-masters', sportEventId: MASTERS });
const COVERED_SLOTS: ContestCoveredSlot[] = [TOURNAMENT];
const ENTRY_SLOT = TOURNAMENT.contestSeasonSlotId;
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
    affiliatedWithSportLeague: true,
  };
}

/** A field row of the world's event: a golfer's, or one of another sport, with no standing of its own. */
type FieldRow = Omit<ReturnType<typeof golfer>, 'standing'> & {
  standing: ReturnType<typeof golfer>['standing'] | null;
};

function pick(id: string, entryId: string, sportEventId: string, sportEventParticipantId: string | null) {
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
    // A roster entry keeps one row, on the contest's first covered slot (#2016).
    slots: [{ contestSeasonSlotId: ENTRY_SLOT, status: submitted.length > 0 ? 'SUBMITTED' as const : 'DRAFT' as const }],
    createdAt: T,
    updatedAt: T,
  };
}

/** A Masters contest: entry A leads (-6) and entry B trails (-1). One counted golfer per entry. */
function world({
  rules = { contestType: 'TIERED', picksPerTier: 1, countedScores: 1 },
  scoring = TEST_SCORING,
  contestCount = 1,
  contestType,
  configurationReadFails = false,
  coveredSlots = COVERED_SLOTS,
  compositeTotals = [],
  matches = [],
  finalBoxScores = NO_FINAL_BOX_SCORE_WAIT,
  leagueIsActive = true,
  goneWithItsLeague = false,
  tiebreaker = null,
  now,
  years = OPEN_CHAMPIONSHIP_YEARS,
}: {
  rules?: Record<string, unknown>;
  scoring?: ContestScoring;
  contestCount?: number;
  contestType?: ContestType;
  configurationReadFails?: boolean;
  /** The contest went with its league's delete while the settle waited for the league's lock. */
  goneWithItsLeague?: boolean;
  coveredSlots?: readonly ContestCoveredSlot[];
  /** The players' summed Game scores a composite total reads; the field's rows stand in for the event's player rows. */
  compositeTotals?: ReadonlyArray<CompositeTotal>;
  /** The event's head-to-head games with their results, which a knockout is scored from. */
  matches?: ReadonlyArray<ReturnType<typeof legacyMatch>>;
  /** What a contest picking players waits on before it settles (#2670). */
  finalBoxScores?: Pick<FinalBoxScoreWait, 'waitingOn'>;
  /** An inactive league is read-only to its members, never to settlement (#2692). */
  leagueIsActive?: boolean;
  /** When the settle runs; the service's own clock when left out. */
  now?: () => Date;
  /** Whether the contest's championship year takes no change any more (#4017); open when left out. */
  years?: typeof OPEN_CHAMPIONSHIP_YEARS;
  /** The contest's tiebreaker (#368); none when left out. */
  tiebreaker?: ContestTiebreaker | null;
} = {}) {
  // Each major is four rounds of par 72, the par read off the golfers' finished rounds.
  const course = { roundCount: 4, slotDefinitions: [] as WholeSportEvent['slotDefinitions'] };
  const events = new Map<string, WholeSportEvent>([
    [MASTERS, { id: MASTERS, sport: Sport.GOLF, ...sportPlay(Sport.GOLF), status: SportEventStatus.IN_PROGRESS, startDate: new Date('2026-04-09T12:00:00.000Z'), ...course } as WholeSportEvent],
  ]);
  // `majors`, and for `contestCount` above 1 more contests on the same majors, played alike.
  const contests = new Map<string, Contest>(Array.from({ length: contestCount }, (_, index) => {
    const id = index === 0 ? 'majors' : `majors-${index + 1}`;
    return [id, buildContest({ id, sportEventIds: [MASTERS], coveredSlots: [...coveredSlots], status: ContestStatus.ACTIVE, leagueStatus: leagueIsActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE, ...(contestType && { contestType }) })];
  }));
  const contestOf = (id: string) => {
    const found = contests.get(id);
    if (!found) throw new Error(`No contest ${id}`);
    return found;
  };
  const fields = new Map<string, FieldRow[]>([[MASTERS, [golfer('sep-m1', -6), golfer('sep-m2', -1)]]]);
  const entries = [entry('entry-a', 1, [MASTERS]), entry('entry-b', 2, [MASTERS])];
  const picks = [pick('pick-a-m', 'entry-a', MASTERS, 'sep-m1'), pick('pick-b-m', 'entry-b', MASTERS, 'sep-m2')];
  const slotStandings: ContestEntrySlotStandingResult[] = [];
  const standings: ContestEntryStandingResult[] = [];
  // What the championship was handed at each recording, with the places frozen by then.
  // What the championship finish writer was handed at each call, with the places frozen by then
  // and the status it was handed: COMPLETED is a Re-settle, which replaces the finishes.
  const recorded: Array<{ contestId: string; positions: Array<number | null | undefined>; statusThen: ContestStatus; ranked: ReadonlyArray<{ squadId: string; position: number }> }> = [];
  const championship = {
    failNext: false,
    beforeRecord: null as null | (() => void),
    recordContestFinishes: async (recording: Contest, ranked: ReadonlyArray<{ squadId: string; position: number }>) => {
      championship.beforeRecord?.();
      if (championship.failNext) {
        championship.failNext = false;
        throw new Error('championship write failed');
      }
      recorded.push({ contestId: recording.id, positions: standings.map((row) => row.position), statusThen: recording.status, ranked });
      return standings.length;
    },
  };

  const settledReads = mockFn<ContestEntrySlotStandingRepository['findSlotsSettled']>(async (slots) =>
    new Set(slotStandings
      .filter((row) => slots.some((slot) => slot.contestId === row.contestId && slot.contestSeasonSlotId === row.contestSeasonSlotId))
      .map((row) => row.contestSeasonSlotId)));

  const tiebreakerWrites = mockFn<ContestEntrySlotStandingRepository['saveSettledSlots']>(async () => undefined);
  const eventStandingWrites = mockFn<ContestEntrySlotStandingRepository['upsertMany']>(async (_contestId, _slots, writes) => {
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

  /** The read with a contest's draw and squares Game, which no contest here has: only a squares contest's settle asks it. */
  const drawReads = mockFn<ContestRepository['findWithDrawById']>(async () => null);
  const dueReads = mockFn<ContestRepository['findDueOnSeasonSlot']>(async () => [...contests.values()].map((contest) => ({ id: contest.id, name: contest.name })));
  const dueCounts = mockFn<ContestRepository['countDueOnSeasonSlot']>(async () => contests.size);
  // Each Season slot's results revision, the revision each covered slot was last taken in at, and what each slot's event has played (#4553).
  const resultsRevisions = new Map<string, number>();
  const settledRevisions = new Map<string, number>();
  const slotPlays = new Map<string, EventSlotPlay>();
  const slotsSetByHand = new Set<string>();
  const revisionReads = mockFn<ContestEntrySlotStandingRepository['findSlotRevisions']>(async (contestId) => (contests.get(contestId)?.coveredSlots ?? []).map(({ contestSeasonSlotId, seasonSlotId }) => ({
    contestSeasonSlotId,
    seasonSlotId,
    resultsRevision: resultsRevisions.get(seasonSlotId) ?? 0,
    settledResultsRevision: settledRevisions.get(`${contestId}:${contestSeasonSlotId}`) ?? null,
    statusSetByHand: slotsSetByHand.has(seasonSlotId),
  })));
  const revisionWrites = mockFn<ContestEntrySlotStandingRepository['saveSettledRevisions']>(async (contestId, slots) => {
    for (const { contestSeasonSlotId, resultsRevision } of slots) settledRevisions.set(`${contestId}:${contestSeasonSlotId}`, resultsRevision);
  });
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
  const wakes = jest.spyOn(queue, 'queued');
  /** Each contest move and the jobs written with it. */
  const moves: Array<{ contestId: string; to: ContestStatus; endsAt?: Date | null; settledAt?: Date | null; jobs: readonly BackgroundJobRequest[] }> = [];
  // Contests settle in the settlement jobs (#3414).
  const service = calledVia(new ContestSettlementService({
    years,
    now: () => new Date(),
    ...(now !== undefined && { now }),
    finalBoxScores,
    domainEvents: testDomainEvents({ queue }),
    seats: NO_BRACKET_SEATS,
    polls: NO_POLLS,
    squares: fakeSquaresRepo(),
    championship,
    sportEvents: fakeSportEventRepo({
      findContestEvents: mockFn<SportEventRepository['findContestEvents']>(async (ids) => ids.flatMap((id) => events.get(id) ?? [])),
    }),
    contests: fakeContestRepo({
      findWithSportById: mockFn<ContestRepository['findWithSportById']>(async (id) => contests.get(id) ?? null),
      findDueOnSeasonSlot: dueReads,
      findWithDrawById: drawReads,
      countDueOnSeasonSlot: dueCounts,
      findBySportEvent: mockFn<ContestRepository['findBySportEvent']>(async (sportEventId, statuses) =>
        [...contests.values()].filter((contest) => contest.sportEventIds.includes(sportEventId) && statuses.includes(contest.status))),
      moveStatus: mockFn<ContestRepository['moveStatus']>(async (ids, move) => ids.filter((id) => {
        const contest = contestOf(id);
        if (!(move.from as readonly ContestStatus[]).includes(contest.status)) return false;
        contests.set(id, { ...contest, status: move.to });
        moves.push({ contestId: id, to: move.to, endsAt: move.endsAt, settledAt: move.settledAt, jobs: move.jobs?.([id]) ?? [] });
        return true;
      })),
    }),
    configurations: fakeContestConfigurationRepo({
      findForEditByContest: configurationReadFails ? jest.fn().mockRejectedValue(new Error('database unavailable')) : jest.fn().mockResolvedValue({
        id: 'config-majors',
        contestId: 'majors',
        contestType: 'TIERED',
        rules,
        tiebreaker,
        scoring,
        createdAt: T,
        updatedAt: T,
      }),
    }),
    entries: fakeContestEntryRepo({
      lockLeagueAndEnteredTeams: jest.fn().mockResolvedValue(!goneWithItsLeague),
      findSubmittedOfSlot: mockFn<ContestEntryRepository['findSubmittedOfSlot']>(async (_contestId, contestSeasonSlotId) =>
        entries.filter((row) => row.slots.some((slot) => slot.contestSeasonSlotId === contestSeasonSlotId && slot.status === 'SUBMITTED'))),
      findNamesByContest: mockFn<ContestEntryRepository['findNamesByContest']>(async () => entries),
    }),
    picks: fakeRosterPicks({
      findByEntriesAndEvents: jest.fn().mockImplementation(async (entryIds: readonly string[], sportEventIds: readonly string[]) =>
        picks.filter((row) => entryIds.includes(row.entryId) && sportEventIds.includes(row.sportEventId))),
    }),
    eventField: {
      scoringField: jest.fn().mockImplementation(async (sportEventId: string) => fields.get(sportEventId) ?? []),
      scoringPlayers: jest.fn().mockImplementation(async (sportEventId: string) => fields.get(sportEventId) ?? []),
      bracketTeams: jest.fn().mockResolvedValue([]),
    },
    compositeTotals: { findCompositeTotals: jest.fn().mockResolvedValue(compositeTotals) },
    // No round of the event is called off (#3359); scoring them is contest-leaderboard-reads.test.ts's.
    fieldGames: { findFieldRounds: jest.fn().mockResolvedValue([]) },
    // Golf contests pick no games; a bracket contest's settlement is in bracket-standings.test.ts.
    predictions: { findByEntriesAndEvent: jest.fn().mockResolvedValue([]), saveSettled: jest.fn().mockResolvedValue(undefined) },
    gamePicks: { findByEntriesAndEvents: jest.fn().mockResolvedValue([]), findInSeasonSlots: jest.fn().mockResolvedValue([]) },
    ...gameReadersOver(inMemoryMatchReads(async () => matches)),
    slotStandings: fakeContestEntrySlotStandingRepo({
      findByContest: async (contestId) => slotStandings.filter((row) => row.contestId === contestId),
      findByContests: async (contestIds) => slotStandings.filter((row) => contestIds.includes(row.contestId)),
      sumByEntryOfContest: async (contestId, slotIds) => sumSlotStandingsByEntry(slotStandings.filter((row) => row.contestId === contestId && slotIds.includes(row.contestSeasonSlotId))),
      findSlotsSettled: settledReads,
      upsertMany: eventStandingWrites,
      saveSettledSlots: tiebreakerWrites,
      findSlotRevisions: revisionReads,
      saveSettledRevisions: revisionWrites,
    }),
    slotPlays: { findOfEvents: async (sportEventIds) => [...slotPlays.values()].filter((play) => sportEventIds.includes(play.sportEventId)) },
    standings: fakeContestEntryStandingRepo({
      findByContest: async (contestId) => standings.filter((row) => row.contestId === contestId),
      upsertMany: standingWrites,
    }),
  }), viaJobHandler);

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
    tiebreakerWrites,
    fields,
    picks,
    slotStandings,
    standings,
    entries,
    recorded,
    championship,
    dueReads,
    drawReads,
    dueCounts,
    resultsRevisions,
    settledRevisions,
    revisionReads,
    revisionWrites,
    slotPlays,
    slotsSetByHand,
    contest: () => contestOf('majors'),
    /** Moves a covered slot of every contest to `status`, as the slot's refresh does (18.A). */
    finish: (seasonSlotId: string, status: SeasonSlotStatus = SeasonSlotStatus.COMPLETED) => {
      for (const [id, contest] of contests) {
        contests.set(id, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => (slot.seasonSlotId === seasonSlotId ? { ...slot, status } : slot)) });
      }
    },
  };
}

const SLOT = TOURNAMENT.seasonSlotId;
/** The rows frozen on the contest's one entry slot, as [entry, score, place]. */
const frozenRows = (rows: readonly ContestEntrySlotStandingResult[]) =>
  rows.filter((row) => row.contestSeasonSlotId === ENTRY_SLOT).map((row) => [row.contestEntryId, row.totalScore, row.position]);
const settle = (w: ReturnType<typeof world>, contestId = 'majors', settleAt = T) => w.service.settleContest(contestId, { settleAt });
/** A correction to a settled slot, then the contest's settle (#4553): the slot's results revision raised, as the corrected value's write raises it. */
const settleCorrected = (w: ReturnType<typeof world>, contestId: string, { seasonSlotId, settleAt }: { seasonSlotId: string; settleAt: Date }) => {
  w.resultsRevisions.set(seasonSlotId, (w.resultsRevisions.get(seasonSlotId) ?? 0) + 1);
  return w.service.settleContest(contestId, { settleAt });
};

describe('ContestSettlementService.contestsDueOnSlot and countDueOnSlot', () => {
  it('reads the contests a Season slot is due on once, each by id and name, and counts them once, by the slot, its results revision and whether it finished', async () => {
    const w = world({ contestCount: 2 });
    const slot = { seasonSlotId: SLOT, resultsRevision: 2, finished: true };

    expect((await w.service.contestsDueOnSlot(slot)).map((contest) => contest.id)).toEqual(['majors', 'majors-2']);
    await expect(w.service.countDueOnSlot(slot)).resolves.toBe(2);

    expect(w.dueReads.mock.calls).toEqual([[slot]]);
    expect(w.dueCounts.mock.calls).toEqual([[slot]]);
  });
});

describe('ContestSettlementService.settleContest — a field contest on one event (18.A)', () => {
  it('settles nothing while its covered slot is still being played, reading no standings and waking nothing', async () => {
    const w = world();

    const summary = await settle(w);

    expect(summary).toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.settledReads).not.toHaveBeenCalled();
    expect(w.wakes).not.toHaveBeenCalled();
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it('settles the contest once its slot completes: standings frozen on its one entry slot, totals ranked, and COMPLETED', async () => {
    const w = world();
    w.finish(SLOT);

    const summary = await settle(w);

    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position, row.scoredPickCount]))
      .toEqual([['entry-a', -6, 1, 1], ['entry-b', -1, 2, 1]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(summary).toEqual({ contestId: 'majors', slotsSettled: 1, standingsUpserted: 2, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
  });

  it('saves the winner\'s score to par the tiebreaker guesses ranked against on the slot the event\'s standings are frozen on, and no correct pick count, which roster picks do not have (#3969)', async () => {
    const w = world({ tiebreaker: { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 40 } });
    // The feed places the winner first, at 6 under.
    w.fields.set(MASTERS, (w.fields.get(MASTERS) ?? []).map((row, index) => ({ ...row, standing: { ...expectDefined(row.standing), position: index + 1 } })));
    w.finish(SLOT);

    await settle(w);

    expect(w.tiebreakerWrites.mock.calls).toEqual([['majors', [{ contestSeasonSlotId: ENTRY_SLOT, tiebreakerActual: -6, countedGameCount: null }]]]);
    expect(w.slotStandings.map((row) => row.correctPickCount)).toEqual([null, null]);
    expect(w.standings.map((row) => row.correctPickCount)).toEqual([null, null]);
  });

  it('saves no tiebreaker value for a contest with no tiebreaker (#3969)', async () => {
    const w = world();
    w.finish(SLOT);

    await settle(w);

    expect(w.tiebreakerWrites.mock.calls).toEqual([['majors', [{ contestSeasonSlotId: ENTRY_SLOT, tiebreakerActual: null, countedGameCount: null }]]]);
  });

  it('settles a live contest in an inactive league all the same: standings frozen and COMPLETED, since read-only stops members, not results', async () => {
    const w = world({ leagueIsActive: false });
    w.finish(SLOT);

    const summary = await settle(w);

    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(summary.completed).toBe(true);
  });

  it('settles a Clutch Card on its players\' summed Game scores, higher first, not on the golf field\'s to-par', async () => {
    const w = world({
      contestType: ContestType.CLUTCH_CARD,
      rules: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 1 },
      scoring: { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} },
      compositeTotals: [
        { participantId: 'participant-sep-m1', total: 12, gameCount: 1, asOf: T, stats: [] },
        { participantId: 'participant-sep-m2', total: 31, gameCount: 2, asOf: T, stats: [] },
      ],
    });
    w.finish(SLOT);

    await settle(w);

    expect(frozenRows(w.slotStandings)).toEqual([['entry-b', 31, 1], ['entry-a', 12, 2]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
  });

  /** A field row's race result, official, at a finishing place; nothing else of the row is scored. */
  const runner = (sportEventParticipantId: string, position: number) => ({
    ...golfer(sportEventParticipantId, 0),
    standing: null,
    fieldResults: [{
      sportEventRoundId: 'round-1', roundNumber: 1, gameStatus: MatchStatus.COMPLETED, gameCompletedAt: T, updatedAt: T,
      result: { sportEventRoundMatchSideId: `side-${sportEventParticipantId}`, sideNumber: 1, score: null, periodScores: [], position, startPosition: null, scoreToPar: null, periodsCompleted: null, status: GameSideStatus.FINISHED },
    }],
  });
  /** One decided knockout game in the contest's covered slot, `sep-m1` beating `sep-m2`. */
  const knockoutGame = () => {
    const slot = { ...expectDefined(bracketRoundSlots(1)[0]), slotDefinitionId: expectDefined(COVERED_SLOTS[0]).slotDefinitionId };
    return legacyMatch({
      id: 'match-1', sportEventId: MASTERS, roundNumber: 1, slot, matchNumber: 1, homeSportEventParticipantId: 'sep-m1', awaySportEventParticipantId: 'sep-m2',
      isNeutralSite: true, scheduledDate: null, status: MatchStatus.COMPLETED, winnerSide: MatchSide.HOME, homeScore: null, awayScore: null, homeShootoutScore: null, awayShootoutScore: null,
      ending: MatchEnding.PLAYED, advancesToMatchId: null, advancesToSide: null, seedGroupId: null, seedGroupCode: null, seedGroupName: null, homeSpread: null, completedAt: null, periodScores: [], createdAt: T, updatedAt: T,
    });
  };
  /** The two teams of that game, which have no scores of their own. */
  const knockoutTeams = () => ['sep-m1', 'sep-m2'].map((id) => ({ ...golfer(id, 0), standing: null, fieldResults: [] }));
  const COMPOSITE = [['sep-m1', 12], ['sep-m2', 31]].map(([id, total]) => ({ participantId: `participant-${id}`, total: Number(total), gameCount: 1, asOf: T, stats: [] }));

  // Entry A holds both rows and one counts, whichever the contest's scoring definition ranks better.
  it.each([
    ['STROKES_TO_PAR_TOTAL', Sport.GOLF, TEST_SCORING, null, { 'pick-a-m': -6, 'pick-a-2': -1 }, 'pick-a-m'],
    ['FINISH_POSITION_POINTS', Sport.HORSE_RACING, { scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }], didNotFinishPoints: -1 } }, () => [runner('sep-m1', 2), runner('sep-m2', 1)], { 'pick-a-m': 3, 'pick-a-2': 5 }, 'pick-a-2'],
    ['KNOCKOUT_ROUND_POINTS', Sport.BASKETBALL, DOUBLING_KNOCKOUT_SCORING, knockoutTeams, { 'pick-a-m': 1, 'pick-a-2': 0 }, 'pick-a-m'],
    ['COMPOSITE_TOTAL', Sport.FOOTBALL, { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} }, null, { 'pick-a-m': 12, 'pick-a-2': 31 }, 'pick-a-2'],
  ] as const)('saves each pick of a contest scored by %s at the value it was scored at, the better one COUNTED and equal to the frozen total, the other DROPPED (#3970)', async (_definition, sport, scoring, field, values, counted) => {
    const w = world({ scoring: scoring as ContestScoring, compositeTotals: COMPOSITE, matches: [knockoutGame()] });
    w.events.set(MASTERS, { ...(w.events.get(MASTERS) as WholeSportEvent), sport, ...sportPlay(sport), slotDefinitions: sportEventSlots(sport) });
    w.contests.set('majors', { ...w.contest(), coveredSlotDefinitionIds: COVERED_SLOTS.map((slot) => slot.slotDefinitionId) });
    if (field !== null) w.fields.set(MASTERS, field());
    w.picks.push(pick('pick-a-2', 'entry-a', MASTERS, 'sep-m2'));
    w.finish(SLOT);

    await settle(w);

    const written = expectDefined(expectDefined(w.eventStandingWrites.mock.calls[0])[2].find((row) => row.contestEntryId === 'entry-a'));
    expect(written.rosterPicks).toEqual({
      pool: RosterPickPool.EVENT_FIELD,
      picks: Object.entries(values).map(([pickId, scoredValue]) => ({ pickId, result: pickId === counted ? RosterPickResult.COUNTED : RosterPickResult.DROPPED, scoredValue })),
    });
    expect(written.totalScore).toBe(values[counted]);
  });

  it('saves NOT_SCORED with no value for a held Season team with no row in the event\'s field, beside the golfer that counted (#3970)', async () => {
    const w = world();
    w.picks.push(pick('pick-a-out', 'entry-a', MASTERS, null));
    w.finish(SLOT);

    await settle(w);

    const written = expectDefined(expectDefined(w.eventStandingWrites.mock.calls[0])[2].find((row) => row.contestEntryId === 'entry-a'));
    expect(written.rosterPicks?.picks).toEqual([
      { pickId: 'pick-a-m', result: RosterPickResult.COUNTED, scoredValue: -6 },
      { pickId: 'pick-a-out', result: RosterPickResult.NOT_SCORED, scoredValue: null },
    ]);
  });

  it('leaves a Clutch Card live, freezing nothing, while a Game of its finished slot waits on its final box score, and says when to look again', async () => {
    const waiting = { games: 1, recheckAt: new Date('2026-12-06T22:02:00.000Z'), readJobs: [] };
    const waitingOn = jest.fn(async () => waiting);
    const w = world({
      contestType: ContestType.CLUTCH_CARD,
      rules: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 1 },
      scoring: { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} },
      finalBoxScores: { waitingOn },
    });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting, notLive: false, yearClosed: false, corrected: [] });

    expect(waitingOn).toHaveBeenCalledWith([SLOT]);
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it('waits on final box scores when a Clutch Card\'s slot is settled again after a correction, as its first settle does, and takes nothing in, so the slot stays due', async () => {
    const waiting = { games: 1, recheckAt: new Date('2026-12-06T22:02:00.000Z'), readJobs: [] };
    const waitingOn = jest.fn(async () => waiting);
    const w = world({
      contestType: ContestType.CLUTCH_CARD,
      rules: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 1 },
      scoring: { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} },
      compositeTotals: [{ participantId: 'participant-sep-m1', total: 12, gameCount: 1, asOf: T, stats: [] }],
      finalBoxScores: { waitingOn },
    });
    w.finish(SLOT);

    await expect(settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: T })).resolves.toMatchObject({ slotsSettled: 0, waiting, notLive: false });
    expect(waitingOn).toHaveBeenCalledWith([SLOT]);
    // Nothing was taken in while it waits, so the slot stays due.
    expect(w.revisionWrites).not.toHaveBeenCalled();
  });

  it('settles a contest that is not squares from its covered slots alone, never reading its draw or squares Game', async () => {
    const w = world();
    w.finish(SLOT);

    await expect(settle(w)).resolves.toMatchObject({ completed: true });
    expect(w.drawReads).not.toHaveBeenCalled();
  });

  it('never waits on box scores for a contest that picks no players', async () => {
    const waitingOn = jest.fn(async () => ({ games: 1, recheckAt: new Date(), readJobs: [] }));
    const w = world({ finalBoxScores: { waitingOn } });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toMatchObject({ completed: true, waiting: null, notLive: false });
    expect(waitingOn).not.toHaveBeenCalled();
  });

  it('writes the event\'s live standings job with the frozen standings and wakes the runner once for it, besides the wake for the contest\'s completion', async () => {
    const w = world();
    w.finish(SLOT);

    await settle(w);

    expect(w.eventStandingWrites.mock.calls.map(([, , , jobs]) => jobs)).toEqual([[
      expect.objectContaining({ type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS, payload: { sportEventId: MASTERS } }),
    ]]);
    expect(w.wakes).toHaveBeenCalledTimes(2);
  });

  it('waits for the last of its covered slots, then settles on the completed ones', async () => {
    const second = buildCoveredSlot({ seasonSlotId: 'season-slot-masters-2', sportEventId: MASTERS });
    const w = world({ coveredSlots: [TOURNAMENT, second] });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 0, completed: false });
    expect(w.slotStandings).toEqual([]);

    w.finish(second.seasonSlotId, SeasonSlotStatus.CANCELLED);
    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 1, standingsUpserted: 2, completed: true });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
  });

  it('hands the contest to the league championship after its places are frozen and before it is COMPLETED', async () => {
    const w = world();
    w.finish(SLOT);

    await settle(w);

    expect(w.recorded).toEqual([{
      contestId: 'majors', positions: [1, 2], statusThen: ContestStatus.ACTIVE,
      ranked: [{ squadId: 'squad-entry-a', position: 1 }, { squadId: 'squad-entry-b', position: 2 }],
    }]);
  });

  it('leaves the contest ACTIVE when its championship finishes cannot be written, and a retry completes it without freezing the slot again', async () => {
    const w = world();
    w.finish(SLOT);
    w.championship.failNext = true;

    await expect(settle(w)).rejects.toThrow('championship write failed');
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 0, completed: true });
    expect(w.eventStandingWrites).toHaveBeenCalledTimes(1);
    expect(w.recorded.map((row) => row.contestId)).toEqual(['majors']);
  });

  it('does not rewrite a slot\'s frozen standings when a late score correction arrives before a retry', async () => {
    const w = world();
    w.finish(SLOT);
    w.championship.failNext = true;
    await expect(settle(w)).rejects.toThrow('championship write failed');
    w.fields.set(MASTERS, [golfer('sep-m1', 4), golfer('sep-m2', -1)]);

    await settle(w);

    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.settledReads.mock.calls.at(-1)).toEqual([[{ contestId: 'majors', contestSeasonSlotId: ENTRY_SLOT }]]);
  });

  it('stamps the standings with the settle time when no golfer in the field carries one', async () => {
    const w = world();
    const settleAt = new Date('2026-04-13T01:00:00.000Z');
    w.fields.set(MASTERS, (w.fields.get(MASTERS) ?? []).map((row) => ({ ...row, standing: { ...expectDefined(row.standing), asOf: null } })));
    w.finish(SLOT);

    await settle(w, 'majors', settleAt);

    expect(w.slotStandings.map((row) => row.asOf)).toEqual([settleAt, settleAt]);
  });

  it('freezes the event\'s standings as of the latest score of any golfer in the field, wherever that golfer is listed', async () => {
    const w = world();
    const latest = new Date(T.getTime() + 60 * 60 * 1000);
    w.fields.set(MASTERS, (w.fields.get(MASTERS) ?? []).map((row, index) => ({ ...row, standing: { ...expectDefined(row.standing), asOf: index === 0 ? T : latest } })));
    w.finish(SLOT);

    await settle(w, 'majors', new Date('2026-06-02T00:00:00.000Z'));

    expect(w.slotStandings.map((row) => row.asOf)).toEqual([latest, latest]);
    expect(w.standings.map((row) => row.asOf)).toEqual([latest, latest]);
  });

  it('stamps every standing settled when the settle ran, two hours after the slot finished, keeping the standings as of and the contest ended and settled at the finish, so late settles never reorder contests (#2690)', async () => {
    const finishedAt = new Date('2026-04-13T01:00:00.000Z');
    const ranAt = new Date('2026-04-13T03:00:00.000Z');
    const w = world({ now: () => ranAt });
    w.fields.set(MASTERS, (w.fields.get(MASTERS) ?? []).map((row) => ({ ...row, standing: { ...expectDefined(row.standing), asOf: null } })));
    w.finish(SLOT);

    await settle(w, 'majors', finishedAt);

    expect(w.slotStandings.map((row) => [row.asOf, row.settledAt])).toEqual([[finishedAt, ranAt], [finishedAt, ranAt]]);
    expect(w.standings.map((row) => [row.asOf, row.settledAt])).toEqual([[finishedAt, ranAt], [finishedAt, ranAt]]);
    expect(w.moves.map(({ endsAt, settledAt }) => ({ endsAt, settledAt }))).toEqual([{ endsAt: finishedAt, settledAt: finishedAt }]);
  });

  it('counts no completion when another settle completed the contest first, though it writes the totals', async () => {
    const w = world();
    w.finish(SLOT);
    w.championship.beforeRecord = () => w.contests.set('majors', { ...w.contest(), status: ContestStatus.COMPLETED });

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 1, standingsUpserted: 2, completed: false });
  });

  it('completes with no standings a contest whose slot was completed by hand before it was played in any event', async () => {
    const w = world({ coveredSlots: [{ ...TOURNAMENT, sportEventId: null }] });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    expect(w.slotStandings).toEqual([]);
  });
});

// A roster contest covering more than one event (#2971, a whole-Season sweepstake): the same
// settlement path as a one-event contest, each event frozen once on its first covered slot.
describe('ContestSettlementService.settleContest — a field contest over several events (#2971)', () => {
  const OPEN = 'event-open';
  const OPEN_ROUND_ONE = buildCoveredSlot({ seasonSlotId: 'season-slot-open-1', sportEventId: OPEN });
  const OPEN_ROUND_TWO = buildCoveredSlot({ seasonSlotId: 'season-slot-open-2', sportEventId: OPEN });
  const OPEN_SLOT = OPEN_ROUND_ONE.contestSeasonSlotId;
  /** The Masters (entry A -6, entry B -1) and then the Open over two covered slots (entry A +2, entry B -4). */
  function twoEvents() {
    const w = world({ coveredSlots: [TOURNAMENT, OPEN_ROUND_ONE, OPEN_ROUND_TWO] });
    w.events.set(OPEN, { ...(w.events.get(MASTERS) as WholeSportEvent), id: OPEN });
    w.contests.set('majors', { ...w.contest(), sportEventIds: [MASTERS, OPEN] });
    w.fields.set(OPEN, [golfer('sep-o1', 2), golfer('sep-o2', -4)]);
    w.picks.push(pick('pick-a-o', 'entry-a', OPEN, 'sep-o1'), pick('pick-b-o', 'entry-b', OPEN, 'sep-o2'));
    return w;
  }
  /** The rows frozen on one of the contest's slots, by entry, as [entry, score, place]. */
  const frozenOn = (rows: readonly ContestEntrySlotStandingResult[], contestSeasonSlotId: string) => rows
    .filter((row) => row.contestSeasonSlotId === contestSeasonSlotId)
    .map((row) => [row.contestEntryId, row.totalScore, row.position] as const)
    .sort(([left], [right]) => left.localeCompare(right));

  it('freezes the first event\'s standings when its slots finish, on its first covered slot, and leaves the contest ACTIVE with no totals while a later event is to play', async () => {
    const w = twoEvents();
    w.finish(SLOT);

    const summary = await settle(w);

    expect(frozenOn(w.slotStandings, ENTRY_SLOT)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.slotStandings).toHaveLength(2);
    expect(w.standings).toEqual([]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
    expect(summary).toEqual({ contestId: 'majors', slotsSettled: 1, standingsUpserted: 0, completed: false, waiting: null, notLive: false, yearClosed: false, corrected: [] });
  });

  it('takes in a finished slot after the one the contest ended early on as it stands, settling nothing on it, so the contest is not due on it again (#4625, #4553)', async () => {
    const w = twoEvents();
    w.finish(SLOT);
    await settle(w);
    const frozen = structuredClone(w.slotStandings);
    // Ended on its first slot, with the Open's first slot finished since and its results corrected once.
    w.contests.set('majors', { ...w.contest(), status: ContestStatus.COMPLETED, coveredSlots: markSlotsAfterEnd(w.contest().coveredSlots, ENTRY_SLOT) });
    w.finish(OPEN_ROUND_ONE.seasonSlotId);
    w.resultsRevisions.set(OPEN_ROUND_ONE.seasonSlotId, 1);
    w.revisionWrites.mockClear();

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0, corrected: [] });

    expect(w.revisionWrites.mock.calls.flatMap(([, slots]) => slots.map((slot) => [slot.contestSeasonSlotId, slot.resultsRevision]))).toEqual([[OPEN_SLOT, 1]]);
    expect(w.slotStandings).toEqual(frozen);
    // Taken in at the slot's revision, a second settle finds nothing due.
    w.revisionWrites.mockClear();
    await settle(w);
    expect(w.revisionWrites.mock.calls.flatMap(([, slots]) => slots)).toEqual([]);
  });

  it('stays ACTIVE with its one event frozen and no totals while a slot it covers is held by no event yet, though every held slot finished', async () => {
    // A whole-Season contest covers its knockout's slots before the knockout event exists.
    const w = world({ coveredSlots: [TOURNAMENT, buildCoveredSlot({ seasonSlotId: 'season-slot-not-held', sportEventId: null })] });
    w.finish(SLOT);

    const summary = await settle(w);

    expect(frozenOn(w.slotStandings, ENTRY_SLOT)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.standings).toEqual([]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
    expect(summary).toMatchObject({ slotsSettled: 1, standingsUpserted: 0, completed: false });
  });

  it('freezes no event while one of the slots the contest covers there is still to finish', async () => {
    const w = twoEvents();
    w.finish(SLOT);
    await settle(w);
    w.finish(OPEN_ROUND_ONE.seasonSlotId);

    const summary = await settle(w);

    expect(frozenOn(w.slotStandings, OPEN_SLOT)).toEqual([]);
    expect(w.eventStandingWrites).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ slotsSettled: 0, completed: false });
  });

  it('freezes the last event once its last slot finishes, keeps the first event\'s frozen standings as they were, ranks the totals across both and completes the contest', async () => {
    const w = twoEvents();
    w.finish(SLOT);
    await settle(w);
    // A score moving after its event was frozen changes nothing without a Re-settle.
    w.fields.set(MASTERS, [golfer('sep-m1', 0), golfer('sep-m2', 0)]);
    w.finish(OPEN_ROUND_ONE.seasonSlotId);
    w.finish(OPEN_ROUND_TWO.seasonSlotId);

    const summary = await settle(w);

    expect(frozenOn(w.slotStandings, ENTRY_SLOT)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(frozenOn(w.slotStandings, OPEN_SLOT)).toEqual([['entry-a', 2, 2], ['entry-b', -4, 1]]);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position])).toEqual([['entry-b', -5, 1], ['entry-a', -4, 2]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(summary).toEqual({ contestId: 'majors', slotsSettled: 1, standingsUpserted: 2, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
  });

  it('writes the contest\'s totals as of the latest frozen event, whichever event was frozen first', async () => {
    const w = twoEvents();
    const openAsOf = new Date('2026-07-20T22:00:00.000Z');
    w.fields.set(OPEN, [golfer('sep-o1', 2), golfer('sep-o2', -4)].map((row) => ({ ...row, standing: { ...expectDefined(row.standing), asOf: openAsOf } })));
    w.finish(SLOT);
    await settle(w);
    w.finish(OPEN_ROUND_ONE.seasonSlotId);
    w.finish(OPEN_ROUND_TWO.seasonSlotId);

    await settle(w, 'majors', new Date('2026-08-01T00:00:00.000Z'));

    expect(w.standings.map((row) => row.asOf)).toEqual([openAsOf, openAsOf]);
  });

  it('writes the contest\'s totals as of the latest frozen event when the event frozen last is the one listed first', async () => {
    const w = twoEvents();
    const mastersAsOf = new Date('2026-07-25T22:00:00.000Z');
    w.fields.set(MASTERS, (w.fields.get(MASTERS) ?? []).map((row) => ({ ...row, standing: { ...expectDefined(row.standing), asOf: mastersAsOf } })));
    w.finish(OPEN_ROUND_ONE.seasonSlotId);
    w.finish(OPEN_ROUND_TWO.seasonSlotId);
    await settle(w);
    w.finish(SLOT);

    await settle(w, 'majors', new Date('2026-08-01T00:00:00.000Z'));

    expect(w.standings.map((row) => row.asOf)).toEqual([mastersAsOf, mastersAsOf]);
  });

  it('freezes every finished event of one run in one write, when two events finish before the contest is settled', async () => {
    const w = twoEvents();
    for (const slot of [TOURNAMENT, OPEN_ROUND_ONE, OPEN_ROUND_TWO]) w.finish(slot.seasonSlotId);

    const summary = await settle(w);

    expect(w.eventStandingWrites).toHaveBeenCalledTimes(1);
    expect([frozenOn(w.slotStandings, ENTRY_SLOT).length, frozenOn(w.slotStandings, OPEN_SLOT).length]).toEqual([2, 2]);
    expect(summary).toMatchObject({ slotsSettled: 2, standingsUpserted: 2, completed: true });
  });

  it('settles one event again after a correction, leaving the other event\'s frozen standings alone, and re-ranks the totals', async () => {
    const w = twoEvents();
    for (const slot of [TOURNAMENT, OPEN_ROUND_ONE, OPEN_ROUND_TWO]) w.finish(slot.seasonSlotId);
    await settle(w);
    w.fields.set(OPEN, [golfer('sep-o1', -9), golfer('sep-o2', -4)]);
    w.fields.set(MASTERS, [golfer('sep-m1', 0), golfer('sep-m2', 0)]);

    await settleCorrected(w, 'majors', { seasonSlotId: OPEN_ROUND_TWO.seasonSlotId, settleAt: new Date('2026-07-25T12:00:00.000Z') });

    expect(frozenOn(w.slotStandings, ENTRY_SLOT)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(frozenOn(w.slotStandings, OPEN_SLOT)).toEqual([['entry-a', -9, 1], ['entry-b', -4, 2]]);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position])).toEqual([['entry-b', -5, 2], ['entry-a', -15, 1]]);
  });
});

describe('ContestSettlementService.settleContest — a slot settled again after a correction (18.B, #4553)', () => {
  const CORRECTED_AT = new Date('2026-04-20T12:00:00.000Z');

  it('rewrites the frozen standings and totals of a COMPLETED contest from the corrected scores, hands the championship finish writer the new places on the COMPLETED contest so it replaces them, and keeps it COMPLETED without moving it', async () => {
    const w = world();
    w.finish(SLOT);
    await settle(w);
    w.fields.set(MASTERS, [golfer('sep-m1', -1), golfer('sep-m2', -6)]);
    const movesBefore = w.moves.length;

    const summary = await settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT });

    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -1, 2], ['entry-b', -6, 1]]);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position])).toEqual([['entry-a', -1, 2], ['entry-b', -6, 1]]);
    expect(w.contest().status).toBe(ContestStatus.COMPLETED);
    expect(w.moves).toHaveLength(movesBefore);
    expect(w.recorded.map(({ contestId, statusThen, positions }) => ({ contestId, statusThen, positions }))).toEqual([
      { contestId: 'majors', statusThen: ContestStatus.ACTIVE, positions: [1, 2] },
      { contestId: 'majors', statusThen: ContestStatus.COMPLETED, positions: [2, 1] },
    ]);
    expect(summary).toMatchObject({ contestId: 'majors', slotsSettled: 1, standingsUpserted: 2, completed: false, waiting: null, notLive: false });
  });

  it('freezes nothing again on a slot the contest does not cover, its places standing, and settles nothing for a contest that is gone', async () => {
    const w = world();
    w.finish(SLOT);
    await settle(w);
    w.fields.set(MASTERS, [golfer('sep-m1', -1), golfer('sep-m2', -6)]);

    await expect(settleCorrected(w, 'majors', { seasonSlotId: 'another-slot', settleAt: CORRECTED_AT })).resolves.toMatchObject({ slotsSettled: 0 });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.recorded.map((row) => row.positions)).not.toContainEqual([2, 1]);
    await expect(settleCorrected(w, 'gone', { seasonSlotId: SLOT, settleAt: CORRECTED_AT })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0 });
  });

  it('settles a slot for the first time in a championship year that has begun to close, and refuses to settle it again there, its standings and finishes left as they were (#4017)', async () => {
    const w = world({ years: FROZEN_CHAMPIONSHIP_YEARS });
    w.finish(SLOT);
    await settle(w);
    const settledRows = structuredClone(w.slotStandings);
    expect(frozenRows(settledRows)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    w.fields.set(MASTERS, [golfer('sep-m1', -1), golfer('sep-m2', -6)]);

    await expect(settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT })).resolves.toMatchObject({ yearClosed: true, slotsSettled: 0, standingsUpserted: 0 });

    expect(w.slotStandings).toEqual(settledRows);
    expect(w.standings.map((row) => [row.contestEntryId, row.totalScore, row.position])).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(w.recorded).toHaveLength(1);
  });
});

describe('ContestSettlementService.settleContest — what a slot\'s results revision makes due (#4553)', () => {
  const CORRECTED_AT = new Date('2026-04-20T12:00:00.000Z');
  const savedRevision = (w: ReturnType<typeof world>) => w.settledRevisions.get(`majors:${ENTRY_SLOT}`);
  const correctScores = (w: ReturnType<typeof world>) => w.fields.set(MASTERS, [golfer('sep-m1', -1), golfer('sep-m2', -6)]);

  it('settles a finished slot never taken in and saves the revision it read; leaves a slot taken in at its revision alone, writing nothing; and settles again a slot taken in at a lower revision, saving the higher one', async () => {
    const w = world();
    w.finish(SLOT);

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 1, completed: true });
    expect(savedRevision(w)).toBe(0);
    const writesAfterFirst = [w.eventStandingWrites.mock.calls.length, w.standingWrites.mock.calls.length, w.revisionWrites.mock.calls.length];

    correctScores(w);
    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0, corrected: [] });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect([w.eventStandingWrites.mock.calls.length, w.standingWrites.mock.calls.length]).toEqual(writesAfterFirst.slice(0, 2));

    await expect(settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT })).resolves.toMatchObject({ slotsSettled: 1, standingsUpserted: 2 });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -1, 2], ['entry-b', -6, 1]]);
    expect(savedRevision(w)).toBe(1);
  });

  it('reads the revisions before the contest or any result, so a correction that lands while it settles leaves the slot saved at the lower revision and due again', async () => {
    const w = world();
    w.finish(SLOT);
    const order: string[] = [];
    w.revisionReads.mockImplementationOnce(async (contestId) => {
      order.push('revisions');
      return w.contest().coveredSlots.map(({ contestSeasonSlotId, seasonSlotId }) => ({ contestSeasonSlotId, seasonSlotId, resultsRevision: 0, settledResultsRevision: w.settledRevisions.get(`${contestId}:${contestSeasonSlotId}`) ?? null, statusSetByHand: false }));
    });
    w.settledReads.mockImplementationOnce(async () => { order.push('standings'); return new Set<string>(); });
    // The correction commits, with its raise, as the settle is about to write the finishes.
    w.championship.beforeRecord = () => {
      w.championship.beforeRecord = null;
      correctScores(w);
      w.resultsRevisions.set(SLOT, 1);
    };

    await settle(w);

    expect(order).toEqual(['revisions', 'standings']);
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(savedRevision(w)).toBe(0);

    await expect(settle(w, 'majors', CORRECTED_AT)).resolves.toMatchObject({ slotsSettled: 1 });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -1, 2], ['entry-b', -6, 1]]);
    expect(savedRevision(w)).toBe(1);
  });

  it('leaves a corrected slot\'s saved standings as they are, and the slot due, while its games no longer complete it; writes it once they complete it again; and writes one a root admin completed by hand whatever its games say', async () => {
    const w = world();
    w.finish(SLOT);
    await settle(w);
    correctScores(w);
    // Stroke play: the feed no longer calls the slot's play final.
    w.slotPlays.set(SLOT, { sportEventId: MASTERS, seasonSlotId: SLOT, matchStatuses: [MatchStatus.IN_PROGRESS], feedFinal: false });

    await expect(settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT })).resolves.toMatchObject({ slotsSettled: 0, yearClosed: false, corrected: [] });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -6, 1], ['entry-b', -1, 2]]);
    expect(savedRevision(w)).toBe(0);

    w.slotPlays.set(SLOT, { sportEventId: MASTERS, seasonSlotId: SLOT, matchStatuses: [MatchStatus.COMPLETED], feedFinal: true });
    await expect(settle(w, 'majors', CORRECTED_AT)).resolves.toMatchObject({ slotsSettled: 1 });
    expect(frozenRows(w.slotStandings)).toEqual([['entry-a', -1, 2], ['entry-b', -6, 1]]);
    expect(savedRevision(w)).toBe(1);

    const byHand = world();
    byHand.finish(SLOT);
    await settle(byHand);
    correctScores(byHand);
    byHand.slotPlays.set(SLOT, { sportEventId: MASTERS, seasonSlotId: SLOT, matchStatuses: [MatchStatus.IN_PROGRESS], feedFinal: false });
    byHand.slotsSetByHand.add(SLOT);
    await expect(settleCorrected(byHand, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT })).resolves.toMatchObject({ slotsSettled: 1 });
    expect(frozenRows(byHand.slotStandings)).toEqual([['entry-a', -1, 2], ['entry-b', -6, 1]]);
  });

  it('answers the jobs that tell of corrected results, keyed by the contest, the slot and the revision, only when settling again changed something saved; a settle that saves the same values again tells nobody', async () => {
    const w = world();
    w.finish(SLOT);
    await settle(w);

    const same = await settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT });
    expect(same).toMatchObject({ slotsSettled: 1, corrected: [] });
    expect(savedRevision(w)).toBe(1);

    correctScores(w);
    const changed = await settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: CORRECTED_AT });
    expect(changed.corrected.map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS, { contestId: 'majors', seasonSlotId: SLOT }, `CONTEST_RESULTS_CORRECTED_EMAILS:majors:${SLOT}:2`],
      [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION, { contestId: 'majors', seasonSlotId: SLOT }, `FLAG_CROWNED_CUP_CORRECTION:majors:${SLOT}:2`],
    ]);
  });

  it('takes in a corrected slot of a bracket scored once over all its slots while a later slot is still to finish, saving its revision with nothing frozen, so the contest is not due on it again', async () => {
    const semifinals = buildCoveredSlot({ seasonSlotId: 'season-slot-semifinals', sportEventId: MASTERS });
    const final = buildCoveredSlot({ seasonSlotId: 'season-slot-final', sportEventId: MASTERS });
    const w = world({ contestType: ContestType.BRACKET, coveredSlots: [semifinals, final] });
    w.finish(semifinals.seasonSlotId);
    await settle(w);
    expect(w.settledRevisions.get(`majors:${semifinals.contestSeasonSlotId}`)).toBe(0);

    await expect(settleCorrected(w, 'majors', { seasonSlotId: semifinals.seasonSlotId, settleAt: CORRECTED_AT })).resolves.toMatchObject({ slotsSettled: 0, standingsUpserted: 0, completed: false, corrected: [] });

    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.settledRevisions.get(`majors:${semifinals.contestSeasonSlotId}`)).toBe(1);
    expect(w.settledRevisions.has(`majors:${final.contestSeasonSlotId}`)).toBe(false);
    expect(slotsDueOf(w.contest().coveredSlots, await w.revisionReads('majors'))).toEqual([]);
  });
});

describe('ContestSettlementService.settleContest — a cancelled slot counts for nothing (#743)', () => {
  it('completes a contest whose every covered slot is cancelled, with no standings, and writes its board rebuild with the move', async () => {
    const w = world();
    w.finish(SLOT, SeasonSlotStatus.CANCELLED);

    const summary = await settle(w);

    expect(summary).toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.eventStandingWrites).not.toHaveBeenCalled();
    expect(w.moves.map(({ contestId, to }) => [contestId, to])).toEqual([['majors', ContestStatus.COMPLETED]]);
  });

  it('counts a bracket contest whose every slot is cancelled not completed when another settle completed it first', async () => {
    const w = world({ contestType: ContestType.BRACKET });
    w.finish(SLOT, SeasonSlotStatus.CANCELLED);
    w.championship.beforeRecord = () => w.contests.set('majors', { ...w.contest(), status: ContestStatus.COMPLETED });

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 0, completed: false });
  });

  it('hands the championship only the entries the final standings place', async () => {
    const w = world({ contestType: ContestType.BRACKET });
    w.standings.push(
      { id: 'standing-entry-a', contestId: 'majors', contestEntryId: 'entry-a', position: 1, displayPosition: '1', scoredPickCount: 1, totalScore: 10, asOf: T, settledAt: T, correctPickCount: null },
      { id: 'standing-entry-b', contestId: 'majors', contestEntryId: 'entry-b', position: null, displayPosition: null, scoredPickCount: 0, totalScore: null, asOf: T, settledAt: T, correctPickCount: null },
    );
    w.finish(SLOT, SeasonSlotStatus.CANCELLED);

    await settle(w);

    expect(w.recorded.at(-1)?.ranked).toEqual([{ squadId: 'squad-entry-a', position: 1 }]);
  });
});

describe('ContestSettlementService.settleContest — contests it leaves alone or cannot score', () => {
  it('settles nothing of a bracket while one of its covered slots is still to finish, as a bracket is scored once over all of them, and wakes nothing', async () => {
    const semifinals = buildCoveredSlot({ seasonSlotId: 'season-slot-semifinals', sportEventId: MASTERS });
    const final = buildCoveredSlot({ seasonSlotId: 'season-slot-final', sportEventId: MASTERS });
    const w = world({ contestType: ContestType.BRACKET, coveredSlots: [semifinals, final] });
    w.finish(semifinals.seasonSlotId);

    const summary = await settle(w);

    expect(summary).toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.wakes).not.toHaveBeenCalled();
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it.each([
    ['a contest that is not found', 'no-such-contest', null],
    ['a COMPLETED contest', 'majors', ContestStatus.COMPLETED],
    ['a DRAFT contest', 'majors', ContestStatus.DRAFT],
  ])('settles nothing for %s', async (_case, contestId, status) => {
    const w = world();
    if (status) w.contests.set('majors', { ...w.contest(), status });
    w.finish(SLOT);

    await expect(settle(w, contestId)).resolves.toEqual({ contestId, slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    expect(w.slotStandings).toEqual([]);
  });

  it('settles nothing of an OPEN contest and says it has still to go live when the settle waits for that, leaving it OPEN, and settles it as it stands when the settle does not wait', async () => {
    const waited = world();
    waited.contests.set('majors', { ...waited.contest(), status: ContestStatus.OPEN });
    waited.finish(SLOT);

    await expect(waited.service.settleContestOnceLive('majors', { settleAt: T })).resolves.toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: true, yearClosed: false, corrected: [] });
    expect([waited.slotStandings, waited.contest().status]).toEqual([[], ContestStatus.OPEN]);

    const asItStands = world();
    asItStands.contests.set('majors', { ...asItStands.contest(), status: ContestStatus.OPEN });
    asItStands.finish(SLOT);

    expect(await asItStands.service.settleContest('majors', { settleAt: T })).toMatchObject({ slotsSettled: 1, notLive: false });
  });

  it.each([
    ['a live contest, which it settles', ContestStatus.ACTIVE, 1],
    ['a COMPLETED contest, which is never settled again', ContestStatus.COMPLETED, 0],
    ['a DRAFT contest, which can never go live without its commissioner', ContestStatus.DRAFT, 0],
  ])('does not wait for %s to go live', async (_case, status, slotsSettled) => {
    const w = world();
    w.contests.set('majors', { ...w.contest(), status });
    w.finish(SLOT);

    expect(await w.service.settleContestOnceLive('majors', { settleAt: T })).toMatchObject({ slotsSettled, notLive: false });
  });

  it('re-settles nothing of a DRAFT contest, whatever its finished slot holds', async () => {
    const w = world();
    w.contests.set('majors', { ...w.contest(), status: ContestStatus.DRAFT });
    w.finish(SLOT);

    await expect(settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: T })).resolves.toEqual({ yearClosed: false, corrected: [], contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false });
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
  });

  it('settles and re-settles nothing, writing nothing and leaving the contest as it was, when its league\'s delete took the contest while the settle waited for the league', async () => {
    const w = world({ goneWithItsLeague: true });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    await expect(settleCorrected(w, 'majors', { seasonSlotId: SLOT, settleAt: T })).resolves.toEqual({ yearClosed: false, corrected: [], contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false });
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it('leaves a squares contest to its game, settling nothing by its slot', async () => {
    const w = world({ contestType: ContestType.SQUARES });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toMatchObject({ slotsSettled: 0, completed: false });
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  // Settling under a guessed rule would pay the wrong entries, so each case refuses the contest:
  // no standings, the contest stays live, and the job fails for good, so Activity shows it red
  // with Retry for once its configuration is fixed, rather than a green job that settled nothing.
  it.each([
    ['no counting rule (countedScores missing)', { rules: { contestType: 'TIERED', picksPerTier: 1 } }],
    ['a scoring that scores no participant', { scoring: CORRECT_PICK_SCORING }],
  ])('fails the settlement for good of a contest with %s: no standings are written and it stays ACTIVE', async (_case, options) => {
    const w = world(options);
    w.finish(SLOT);

    await expect(settle(w)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect([w.slotStandings, w.standings]).toEqual([[], []]);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it.each([
    ['no counting rule', { rules: { contestType: 'TIERED', picksPerTier: 1 } }],
    ['a scoring that scores no participant', { scoring: CORRECT_PICK_SCORING }],
  ])('fails the settlement for good of a contest with %s whose slot was completed by hand before it was played: it stays ACTIVE', async (_case, options) => {
    const w = world({ ...options, coveredSlots: [{ ...TOURNAMENT, sportEventId: null }] });
    w.finish(SLOT);

    await expect(settle(w)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect(w.contest().status).toBe(ContestStatus.ACTIVE);
  });

  it('fails the settlement for good of a pick\'em contest whose stored rules are not pick\'em rules: no week is frozen and it stays ACTIVE', async () => {
    const w = world({ contestType: ContestType.PICK_EM });
    w.finish(SLOT);

    await expect(settle(w)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect([w.slotStandings, w.contest().status]).toEqual([[], ContestStatus.ACTIVE]);
  });

  it('fails the settlement for good of a bracket contest whose scoring is not knockout round points: no standings and it stays ACTIVE', async () => {
    const w = world({ contestType: ContestType.BRACKET });
    w.finish(SLOT);

    await expect(settle(w)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    expect([w.slotStandings, w.standings, w.contest().status]).toEqual([[], [], ContestStatus.ACTIVE]);
  });

  it('completes with no standings a bracket contest whose slot was completed by hand before it was played', async () => {
    const w = world({ contestType: ContestType.BRACKET, coveredSlots: [{ ...TOURNAMENT, sportEventId: null }] });
    w.finish(SLOT);

    await expect(settle(w)).resolves.toEqual({ contestId: 'majors', slotsSettled: 0, standingsUpserted: 0, completed: true, waiting: null, notLive: false, yearClosed: false, corrected: [] });
    expect(w.slotStandings).toEqual([]);
  });

  it('fails the settlement of a pick\'em contest whose finished week\'s event is not found, freezing nothing', async () => {
    const w = world({ contestType: ContestType.PICK_EM, rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP }, scoring: PICK_EM_SCORING });
    w.events.delete(MASTERS);
    w.finish(SLOT);

    await expect(settle(w)).rejects.toThrow(`covers a slot of event ${MASTERS}, which was not found`);
    expect(w.slotStandings).toEqual([]);
  });

  it.each([ContestType.BRACKET, ContestType.PICK_EM])('fails the settlement of a %s contest when its rules cannot be read, rather than skipping it as unscorable', async (contestType) => {
    const w = world({ contestType, configurationReadFails: true });
    w.finish(SLOT);

    await expect(settle(w)).rejects.toThrow('database unavailable');
  });
});

describe('ContestSettlementService.settleGameContest (#2691)', () => {
  it('settles nothing for a game it cannot find, and names no contest to settle on it', async () => {
    const w = world();
    const at = new Date('2026-04-13T01:00:00.000Z');

    await expect(w.service.settleGameContest({ contestId: 'majors', sportEventRoundMatchGameId: 'no-such-match', completedAt: at })).resolves.toBe(false);
    await expect(w.service.squaresContestsToSettleOnGame('no-such-match')).resolves.toEqual({ contestIds: [], gameCancelled: false });
  });
});
