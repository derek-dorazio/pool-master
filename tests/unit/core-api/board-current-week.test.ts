import { boardCurrentWeek } from '../../../packages/core-api/src/modules/contests/contest-weeks';

describe('boardCurrentWeek', () => {
  it('opens a weekly board on the latest week that has started, the first before any has, and on none when there is no week', () => {
    const week = (id: string, started: boolean) => ({ id, started });

    expect(boardCurrentWeek([week('w1', true), week('w2', true), week('w3', false)])?.id).toBe('w2');
    expect(boardCurrentWeek([week('w1', false), week('w2', false)])?.id).toBe('w1');
    expect(boardCurrentWeek<{ started: boolean }>([])).toBeUndefined();
  });
});
