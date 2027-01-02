import { ContestStatus } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { buildContest } from './test/contest-admin-fixtures';
import { shownCurrentContests } from './current-contests';

const openSoon = buildContest({ id: 'open-soon', status: ContestStatus.OPEN });
const liveA = buildContest({ id: 'live-a', status: ContestStatus.ACTIVE });
const draft = buildContest({ id: 'draft', status: ContestStatus.DRAFT });
const liveB = buildContest({ id: 'live-b', status: ContestStatus.ACTIVE });

/** As the API sends them, in its order, which the list keeps; the last live one is out of place on purpose. */
const listed = [openSoon, liveA, draft, liveB];

describe('shownCurrentContests', () => {
  it('leaves contests in Set up out and keeps the rest in the order the API lists them, never re-sorting them', () => {
    expect(shownCurrentContests(listed).map((contest) => contest.id)).toEqual(['open-soon', 'live-a', 'live-b']);
  });
});
