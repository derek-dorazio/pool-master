import type { ContestCreate, ContestEntryRoundMatchPredictionChange, ContestRepository, ContestStatusMoveWrite } from '@poolmaster/shared/db';
import {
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
