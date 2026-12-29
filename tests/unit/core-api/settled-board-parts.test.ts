import { LeaderboardKind } from '@poolmaster/contract';
import { SettledBoardParts } from '../../../packages/core-api/src/modules/contests/settled-board-parts';
import { routeUnitOfWorkOverADouble } from '../../support/unit-of-work';

// The settled part of a board of several weeks (#4098): kept under its settled version, so a board
// computed again on a live score reads it from no row, and a settle or Re-settle replaces it.

const PICK_EM = { contestId: 'contest-1', kind: LeaderboardKind.PICK_EM };

/** A read that counts its calls and answers the rows it was given last. */
function countedRead(rows: string[] = ['ann 3']) {
  const state = { calls: 0, rows };
  return { state, read: async () => { state.calls += 1; return state.rows; } };
}

describe('SettledBoardParts', () => {
  it('answers a second read under the same version from the kept part, with no read', async () => {
    const parts = new SettledBoardParts(10);
    const { state, read } = countedRead();

    const first = await parts.of(PICK_EM, 'v1', read);
    state.rows = ['ann 9'];
    const second = await parts.of(PICK_EM, 'v1', read);

    expect([first, second, state.calls]).toEqual([['ann 3'], ['ann 3'], 1]);
  });

  it('reads again once the version moves, and keeps the new part in place of the old', async () => {
    const parts = new SettledBoardParts(10);
    const { state, read } = countedRead();
    await parts.of(PICK_EM, 'v1', read);
    state.rows = ['ann 5'];

    const resettled = await parts.of(PICK_EM, 'v2', read);
    const again = await parts.of(PICK_EM, 'v2', read);

    expect([resettled, again, state.calls]).toEqual([['ann 5'], ['ann 5'], 2]);
  });

  it('keeps each contest\'s and each board kind\'s part apart', async () => {
    const parts = new SettledBoardParts(10);
    const [mine, others, survivors] = [countedRead(['mine']), countedRead(['others']), countedRead(['survivors'])];
    await parts.of(PICK_EM, 'v1', mine.read);

    const other = await parts.of({ ...PICK_EM, contestId: 'contest-2' }, 'v1', others.read);
    const survivor = await parts.of({ ...PICK_EM, kind: LeaderboardKind.SURVIVOR }, 'v1', survivors.read);

    expect([other, survivor, await parts.of(PICK_EM, 'v1', mine.read), mine.state.calls]).toEqual([['others'], ['survivors'], ['mine'], 1]);
  });

  it('shares one read between readers asking for the same version at once', async () => {
    const parts = new SettledBoardParts(10);
    const { state, read } = countedRead();

    await Promise.all([parts.of(PICK_EM, 'v1', read), parts.of(PICK_EM, 'v1', read)]);

    expect(state.calls).toBe(1);
  });

  it('reads every time and keeps nothing for a read that names no version', async () => {
    const parts = new SettledBoardParts(10);
    const { state, read } = countedRead();

    await parts.of(PICK_EM, null, read);
    await parts.of(PICK_EM, null, read);
    await parts.of(PICK_EM, 'v1', read);

    expect(state.calls).toBe(3);
  });

  it('keeps nothing of a read that failed, so the next read tries again', async () => {
    const parts = new SettledBoardParts(10);
    const { state, read } = countedRead();

    await expect(parts.of(PICK_EM, 'v1', async () => { throw new Error('database gone'); })).rejects.toThrow('database gone');

    expect([await parts.of(PICK_EM, 'v1', read), state.calls]).toEqual([['ann 3'], 1]);
  });

  it('reads inside a unit of work and keeps nothing, so the next read outside it reads again', async () => {
    const parts = new SettledBoardParts(10);
    const { state, read } = countedRead();

    await routeUnitOfWorkOverADouble().run(() => parts.of(PICK_EM, 'v1', read));
    await parts.of(PICK_EM, 'v1', read);

    expect(state.calls).toBe(2);
  });

  it('drops the least recently read part past its bound, and keeps none at a bound of 0', async () => {
    const parts = new SettledBoardParts(2);
    const partRead = (contestId: string) => ({ subject: { ...PICK_EM, contestId }, ...countedRead([contestId]) });
    const [one, two, three] = [partRead('contest-1'), partRead('contest-2'), partRead('contest-3')];
    await parts.of(one.subject, 'v1', one.read);
    await parts.of(two.subject, 'v1', two.read);
    await parts.of(one.subject, 'v1', one.read);
    await parts.of(three.subject, 'v1', three.read);

    await parts.of(one.subject, 'v1', one.read);
    await parts.of(two.subject, 'v1', two.read);
    expect([one.state.calls, two.state.calls]).toEqual([1, 2]);

    const none = new SettledBoardParts(0);
    const { state, read } = countedRead();
    await none.of(PICK_EM, 'v1', read);
    await none.of(PICK_EM, 'v1', read);
    expect(state.calls).toBe(2);
  });
});
