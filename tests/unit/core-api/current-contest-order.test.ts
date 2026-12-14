import { describe, expect, it } from '@jest/globals';
import { ContestStatus } from '@poolmaster/shared/domain';
import { inCurrentContestOrder } from '../../../packages/core-api/src/modules/contests/current-contest-order';
import { buildContest } from '../../factories';

describe('inCurrentContestOrder', () => {
  const liveLater = buildContest({ id: 'live-later', status: ContestStatus.ACTIVE });
  const liveSooner = buildContest({ id: 'live-sooner', status: ContestStatus.ACTIVE });
  const openLater = buildContest({ id: 'open-later', status: ContestStatus.OPEN });
  const openSoon = buildContest({ id: 'open-soon', status: ContestStatus.OPEN });
  const openNoStart = buildContest({ id: 'open-no-start', status: ContestStatus.OPEN });
  const draft = buildContest({ id: 'draft', status: ContestStatus.DRAFT });
  const starts = new Map<string, Date | null>([
    ['live-later', new Date('2026-04-02T12:00:00.000Z')],
    ['live-sooner', new Date('2026-04-01T12:00:00.000Z')],
    ['open-later', new Date('2026-05-20T12:00:00.000Z')],
    ['open-soon', new Date('2026-05-01T12:00:00.000Z')],
    ['open-no-start', null],
    ['draft', new Date('2026-03-01T12:00:00.000Z')],
  ]);

  it('lists open contests first, soonest start first with no start yet last, then live ones by start, then set-up ones', () => {
    const ordered = inCurrentContestOrder([draft, liveLater, openNoStart, openLater, liveSooner, openSoon], starts);

    expect(ordered.map((contest) => contest.id)).toEqual(['open-soon', 'open-later', 'open-no-start', 'live-sooner', 'live-later', 'draft']);
  });

  it('puts a contest the starts do not name with the ones that have no start yet', () => {
    const unnamed = buildContest({ id: 'unnamed', status: ContestStatus.OPEN });

    expect(inCurrentContestOrder([unnamed, openSoon], starts).map((contest) => contest.id)).toEqual(['open-soon', 'unnamed']);
  });

  it('keeps two contests with no start yet in the order they were read', () => {
    const second = buildContest({ id: 'second-no-start', status: ContestStatus.OPEN });

    expect(inCurrentContestOrder([openNoStart, second], starts).map((contest) => contest.id)).toEqual(['open-no-start', 'second-no-start']);
  });
});
