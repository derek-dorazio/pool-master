import { ContestStatus } from '@poolmaster/shared/domain';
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
  it('keeps the order the API lists the contests in, never re-sorting them', () => {
    expect(shownCurrentContests(listed, { showDrafts: true }).map((contest) => contest.id)).toEqual(['open-soon', 'live-a', 'draft', 'live-b']);
  });

  it('leaves set-up contests out for a viewer who does not commission the league', () => {
    expect(shownCurrentContests(listed, { showDrafts: false }).map((contest) => contest.id)).toEqual(['open-soon', 'live-a', 'live-b']);
  });
});
