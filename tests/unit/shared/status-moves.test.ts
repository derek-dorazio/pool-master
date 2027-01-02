import type {
  ContestCreate,
  ContestEntryRoundMatchPredictionChange,
  ContestRepository,
  ContestStatusMoveWrite,
  SeasonCompetitionMove,
  SeasonCompetitionStatusRepository,
  SeasonSlotStatusMoveWrite,
  SlotStatusRepository,
  SportEventCreate,
  SportEventRepository,
  SportEventStatusMoveWrite,
} from '@poolmaster/shared/db';
import {
  BACKGROUND_JOB_STATUS_MOVES,
  BackgroundJobStatus,
  CLOSE_FAILED_JOB,
  REQUEUE_FAILED_JOB,
  RETRY_FAILED_ITEMS_OF_JOB,
  PROVIDER_SYNC_RUN_STATUS_MOVES,
  ProviderSyncRunStatus,
  SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS,
  SYNC_RUN_FINISHED_STATUSES,
  syncRunFinished,
  CONTEST_ENTRY_INITIAL_STATUS,
  CONTEST_ENTRY_STATUS_MOVES,
  CONTEST_GOES_LIVE_FROM,
  CONTEST_INITIAL_STATUS,
  CONTEST_SETTLES_FROM,
  CONTEST_STATUS_MOVES,
  ContestEntryStatus,
  ContestStatus,
  contestEntryStatusMoveTo,
  fromsInto,
  isDeclaredStatusMove,
  statusMoveTo,
  type ContestEntryStatusMove,
  type ContestStatusMove,
  type StatusMoves,
  adminSlotStatusMoves,
  declaredStatusMove,
  matchStatusMoveFrom,
  matchStatusMoveTo,
  MatchStatus,
  SEASON_COMPETITION_STATUS_MOVES,
  SEASON_SLOT_STATUS_MOVES,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  SPORT_EVENT_INITIAL_STATUS,
  SPORT_EVENT_STATUS_MOVES,
  SportEventStatus,
  type MatchStatusMove,
  type SeasonCompetitionStatusMove,
  type SeasonSlotStatusMove,
  type SportEventStatusMove,
} from '@poolmaster/shared/domain';

const Light = { RED: 'RED', GREEN: 'GREEN', AMBER: 'AMBER' } as const;
type Light = (typeof Light)[keyof typeof Light];
const LIGHT_MOVES = {
  [Light.RED]: [Light.GREEN],
  [Light.GREEN]: [Light.AMBER],
  [Light.AMBER]: [Light.RED],
} as const satisfies StatusMoves<Light>;

/** Type-only: a value the compiler must accept as `T`, handed back. The argument's type is the assertion. */
function accepts<T>(value: T): T {
  return value;
}

describe('a status\'s declared moves, read from its one table', () => {
  it('reads the statuses a move starts from off the table, in the table\'s order', () => {
    expect(fromsInto(LIGHT_MOVES, Light.RED)).toEqual([Light.AMBER]);
    expect(fromsInto(CONTEST_STATUS_MOVES, ContestStatus.COMPLETED)).toEqual([ContestStatus.OPEN, ContestStatus.ACTIVE]);
    expect(fromsInto(CONTEST_STATUS_MOVES, ContestStatus.DRAFT)).toEqual([]);
  });

  it('builds the move into a status from every status the table declares it from', () => {
    expect(statusMoveTo(LIGHT_MOVES, Light.GREEN)).toEqual({ to: Light.GREEN, from: [Light.RED] });
    expect(contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED)).toEqual({ to: ContestEntryStatus.SUBMITTED, from: [ContestEntryStatus.DRAFT] });
    expect(contestEntryStatusMoveTo(ContestEntryStatus.DRAFT)).toEqual({ to: ContestEntryStatus.DRAFT, from: [ContestEntryStatus.SUBMITTED] });
  });

  it('says whether a move is declared, and never declares a status moving to itself unless its row lists it', () => {
    expect(isDeclaredStatusMove(CONTEST_STATUS_MOVES, ContestStatus.OPEN, ContestStatus.ACTIVE)).toBe(true);
    expect(isDeclaredStatusMove(CONTEST_STATUS_MOVES, ContestStatus.COMPLETED, ContestStatus.OPEN)).toBe(false);
    expect(isDeclaredStatusMove(CONTEST_STATUS_MOVES, ContestStatus.DRAFT, ContestStatus.COMPLETED)).toBe(false);
    expect(isDeclaredStatusMove(CONTEST_ENTRY_STATUS_MOVES, ContestEntryStatus.SUBMITTED, ContestEntryStatus.SUBMITTED)).toBe(false);
  });

  it('derives the statuses a contest goes live and settles from, and the statuses rows are created in', () => {
    expect(CONTEST_GOES_LIVE_FROM).toEqual([ContestStatus.OPEN]);
    expect(CONTEST_SETTLES_FROM).toEqual([ContestStatus.OPEN, ContestStatus.ACTIVE]);
    expect(CONTEST_INITIAL_STATUS).toBe(ContestStatus.DRAFT);
    expect(CONTEST_ENTRY_INITIAL_STATUS).toBe(ContestEntryStatus.DRAFT);
  });

  it('accepts each declared contest and entry move as the type its port takes', () => {
    accepts<ContestStatusMove>({ to: ContestStatus.OPEN, from: [ContestStatus.DRAFT] });
    accepts<ContestStatusMove>({ to: ContestStatus.ACTIVE, from: [ContestStatus.OPEN] });
    accepts<ContestStatusMove>({ to: ContestStatus.COMPLETED, from: [ContestStatus.OPEN, ContestStatus.ACTIVE] });
    // A part of the declared statuses is a declared move too.
    accepts<ContestStatusMove>({ to: ContestStatus.COMPLETED, from: [ContestStatus.ACTIVE] });
    accepts<ContestStatusMoveWrite>({ to: ContestStatus.COMPLETED, from: CONTEST_SETTLES_FROM, endsAt: new Date(0), settledAt: new Date(0) });
    accepts<ContestEntryStatusMove>({ to: ContestEntryStatus.SUBMITTED, from: [ContestEntryStatus.DRAFT] });
    accepts<ContestEntryStatusMove>({ to: ContestEntryStatus.DRAFT, from: [ContestEntryStatus.SUBMITTED] });
    expect(true).toBe(true);
  });

  it('refuses at compile time a contest move its table does not declare', () => {
    // @ts-expect-error Nothing leaves COMPLETED: a settled contest does not reopen.
    accepts<ContestStatusMove>({ to: ContestStatus.OPEN, from: [ContestStatus.COMPLETED] });
    // @ts-expect-error A draft goes live only by being opened first.
    accepts<ContestStatusMove>({ to: ContestStatus.ACTIVE, from: [ContestStatus.DRAFT] });
    // @ts-expect-error A live contest does not go back to OPEN.
    accepts<ContestStatusMove>({ to: ContestStatus.OPEN, from: [ContestStatus.ACTIVE] });
    // @ts-expect-error Nothing moves into DRAFT, the status a contest is created in.
    accepts<ContestStatusMove>({ to: ContestStatus.DRAFT, from: [] });
    // @ts-expect-error One undeclared status among declared ones is refused.
    accepts<ContestStatusMove>({ to: ContestStatus.COMPLETED, from: [ContestStatus.ACTIVE, ContestStatus.DRAFT] });
    // @ts-expect-error The port's write is held the same way, whatever moments ride along.
    accepts<ContestStatusMoveWrite>({ to: ContestStatus.ACTIVE, from: [ContestStatus.COMPLETED], openedAt: new Date(0) });
    expect(true).toBe(true);
  });

  it('refuses at compile time an entry move its table does not declare', () => {
    // @ts-expect-error A submitted week is not submitted again.
    accepts<ContestEntryStatusMove>({ to: ContestEntryStatus.SUBMITTED, from: [ContestEntryStatus.SUBMITTED] });
    // @ts-expect-error A draft is not made a draft again.
    accepts<ContestEntryStatusMove>({ to: ContestEntryStatus.DRAFT, from: [ContestEntryStatus.DRAFT] });
    // @ts-expect-error A save names the move, never a bare status.
    accepts<ContestEntryRoundMatchPredictionChange['slotStatus']>(ContestEntryStatus.SUBMITTED);
    expect(true).toBe(true);
  });

  it('refuses at compile time a status on any contest port input but the move', () => {
    const draft = {} as Omit<ContestCreate, 'status'>;
    // @ts-expect-error A new contest names no status: the adapter writes the initial one.
    accepts<ContestCreate>({ ...draft, status: ContestStatus.OPEN });
    // @ts-expect-error The guarded single-contest write is gone: moveStatus is the one write.
    accepts<keyof ContestRepository>('transitionStatus');
    // @ts-expect-error As is the batch write by its old name.
    accepts<keyof ContestRepository>('transitionStatuses');
    accepts<keyof ContestRepository>('moveStatus');
    expect(true).toBe(true);
  });

  it('refuses at compile time a table that leaves a status without a row', () => {
    // @ts-expect-error AMBER has no row, so the table is not exhaustive over Light.
    const partial = { [Light.RED]: [Light.GREEN], [Light.GREEN]: [Light.AMBER] } as const satisfies StatusMoves<Light>;
    expect(Object.keys(partial)).toHaveLength(2);
  });
});

describe('the event, slot, competition and Match status tables (#3160, E3)', () => {
  it('builds the declared move between two statuses known only at run time, and none for an undeclared move or a status moving to itself', () => {
    expect(declaredStatusMove(SPORT_EVENT_STATUS_MOVES, SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS)).toEqual({ to: SportEventStatus.IN_PROGRESS, from: [SportEventStatus.SCHEDULED] });
    expect(declaredStatusMove(SPORT_EVENT_STATUS_MOVES, SportEventStatus.COMPLETED, SportEventStatus.IN_PROGRESS)).toBeNull();
    expect(declaredStatusMove(SEASON_SLOT_STATUS_MOVES, SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.IN_PROGRESS)).toBeNull();
  });

  it('lets a slot go back to SCHEDULED only from IN_PROGRESS, and keeps COMPLETED and CANCELLED final; a root admin\'s moves are a part of the table', () => {
    expect(fromsInto(SEASON_SLOT_STATUS_MOVES, SeasonSlotStatus.SCHEDULED)).toEqual([SeasonSlotStatus.IN_PROGRESS]);
    expect(SEASON_SLOT_STATUS_MOVES[SeasonSlotStatus.COMPLETED]).toEqual([]);
    expect(SEASON_SLOT_STATUS_MOVES[SeasonSlotStatus.CANCELLED]).toEqual([]);
    for (const from of Object.values(SeasonSlotStatus)) {
      for (const to of adminSlotStatusMoves(from, { playedByEvent: true })) expect(isDeclaredStatusMove(SEASON_SLOT_STATUS_MOVES, from, to)).toBe(true);
    }
  });

  it('lets a competition, a phase, a Match and a Game move from every status to every other, as what they follow does', () => {
    for (const from of Object.values(SeasonCompetitionStatus)) {
      expect(fromsInto(SEASON_COMPETITION_STATUS_MOVES, from)).toEqual(Object.values(SeasonCompetitionStatus).filter((each) => each !== from));
    }
    for (const to of Object.values(MatchStatus)) {
      expect(matchStatusMoveTo(to).from).toEqual(Object.values(MatchStatus).filter((each) => each !== to));
    }
  });

  it('builds a Match move from only the statuses given, leaving out its own `to`', () => {
    expect(matchStatusMoveFrom(MatchStatus.IN_PROGRESS, [MatchStatus.SCHEDULED, MatchStatus.POSTPONED, MatchStatus.IN_PROGRESS]))
      .toEqual({ to: MatchStatus.IN_PROGRESS, from: [MatchStatus.SCHEDULED, MatchStatus.POSTPONED] });
  });

  it('creates an event a draft', () => {
    expect(SPORT_EVENT_INITIAL_STATUS).toBe(SportEventStatus.DRAFT);
  });

  it('refuses at compile time an event or slot move its table does not declare', () => {
    accepts<SportEventStatusMove>({ to: SportEventStatus.SCHEDULED, from: [SportEventStatus.DRAFT] });
    accepts<SeasonSlotStatusMove>({ to: SeasonSlotStatus.CANCELLED, from: [SeasonSlotStatus.SCHEDULED, SeasonSlotStatus.IN_PROGRESS] });
    // @ts-expect-error Nothing leaves COMPLETED: a finished event does not restart.
    accepts<SportEventStatusMove>({ to: SportEventStatus.IN_PROGRESS, from: [SportEventStatus.COMPLETED] });
    // @ts-expect-error Nothing moves back into DRAFT.
    accepts<SportEventStatusMove>({ to: SportEventStatus.DRAFT, from: [SportEventStatus.SCHEDULED] });
    // @ts-expect-error A draft starts only by being released first.
    accepts<SportEventStatusMoveWrite>({ to: SportEventStatus.IN_PROGRESS, from: [SportEventStatus.DRAFT], endDate: new Date(0) });
    // @ts-expect-error A completed slot is final: corrections go through Re-settle.
    accepts<SeasonSlotStatusMove>({ to: SeasonSlotStatus.IN_PROGRESS, from: [SeasonSlotStatus.COMPLETED] });
    // @ts-expect-error Its write is held the same way, whoever sets it.
    accepts<SeasonSlotStatusMoveWrite>({ to: SeasonSlotStatus.SCHEDULED, from: [SeasonSlotStatus.CANCELLED], setBy: { userId: 'admin', at: new Date(0) } });
    // @ts-expect-error A status does not move to itself.
    accepts<SeasonCompetitionStatusMove>({ to: SeasonCompetitionStatus.COMPLETED, from: [SeasonCompetitionStatus.COMPLETED] });
    // @ts-expect-error Nor does a Match's.
    accepts<MatchStatusMove>({ to: MatchStatus.COMPLETED, from: [MatchStatus.COMPLETED] });
    expect(true).toBe(true);
  });

  it('refuses at compile time a status on an event create, and the old status writes by name', () => {
    const event = {} as SportEventCreate;
    // @ts-expect-error A new event names no status: the adapter writes the initial one.
    accepts<SportEventCreate>({ ...event, status: SportEventStatus.SCHEDULED });
    // @ts-expect-error The single-event write is gone: moveStatus is the one write.
    accepts<keyof SportEventRepository>('transitionStatus');
    // @ts-expect-error As is the slot's.
    accepts<keyof SlotStatusRepository>('transitionStatus');
    // @ts-expect-error And the competition's and phase's.
    accepts<keyof SeasonCompetitionStatusRepository>('moveCompetition');
    // @ts-expect-error A competition's status moves by a declared move, never a bare status.
    accepts<SeasonCompetitionMove['status']>({ to: SeasonCompetitionStatus.COMPLETED, from: SeasonCompetitionStatus.IN_PROGRESS });
    expect(true).toBe(true);
  });
});

describe('the third end of a job and of a sync run (#4476)', () => {
  it('lets only a running job end completed with item errors, and lets a root admin alone move it on: its failed items run again, or it is closed (#4495)', () => {
    const into = Object.entries(BACKGROUND_JOB_STATUS_MOVES).filter(([, to]) => (to as readonly string[]).includes(BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS)).map(([from]) => from);

    expect(into).toEqual([BackgroundJobStatus.RUNNING]);
    expect(BACKGROUND_JOB_STATUS_MOVES[BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS]).toEqual([BackgroundJobStatus.RUNNING, BackgroundJobStatus.CLOSED]);
    expect([RETRY_FAILED_ITEMS_OF_JOB, CLOSE_FAILED_JOB].every((move) => (move.from as readonly string[]).includes(BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS))).toBe(true);
    // The whole job is queued again only from FAILED: done items never run twice.
    expect(REQUEUE_FAILED_JOB.from).toEqual([BackgroundJobStatus.FAILED]);
  });

  it('lets only an in-progress sync run end completed with item errors, by the ledger\'s one move, and keeps that end final', () => {
    const into = Object.entries(PROVIDER_SYNC_RUN_STATUS_MOVES).filter(([, to]) => (to as readonly string[]).includes(ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS)).map(([from]) => from);

    expect(into).toEqual([ProviderSyncRunStatus.IN_PROGRESS]);
    expect(SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS).toEqual({ from: [ProviderSyncRunStatus.IN_PROGRESS], to: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS });
    expect(PROVIDER_SYNC_RUN_STATUS_MOVES[ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]).toEqual([]);
  });

  it('calls a run finished, with what it wrote kept, when it completed or completed with item errors, and never a failed or unfinished one', () => {
    expect(Object.values(ProviderSyncRunStatus).filter(syncRunFinished)).toEqual([ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]);
    expect(SYNC_RUN_FINISHED_STATUSES).toEqual([ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]);
  });
});
