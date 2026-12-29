import { jest } from '@jest/globals';
import type { LeagueName, SportEventContestReader, SportEventContestRow } from '@poolmaster/shared/db';
import { ContestStatus } from '@poolmaster/shared/domain';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import { SportEventContestService } from '../../../packages/core-api/src/modules/events/sport-event-contest-service';

// The contests on one event (#1889): the event must exist, and then its contests are read,
// each with its league's name asked of the leagues by id.

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const LEAGUE: LeagueName = { id: 'l1', leagueCode: 'HOOPS', name: 'Office Hoops' };
const CONTEST: SportEventContestRow = {
  id: 'c1', name: 'Sentry pick 6', status: ContestStatus.OPEN, leagueId: 'l1',
  contestTemplate: { id: 't1', name: 'Pick 6' }, entryCount: 3, createdAt: new Date('2026-11-18T15:00:00.000Z'),
};

function setup(requireEvent: (id: string) => Promise<void>, leagues: LeagueName[] = [LEAGUE]) {
  const findContests = jest.fn<SportEventContestReader['findContests']>(async () => [CONTEST]);
  const service = new SportEventContestService({ sportEvents: { requireEvent }, reader: { findContests }, leagues: { findNames: async (ids) => leagues.filter((league) => ids.includes(league.id)) } });
  return { service, findContests };
}

describe('SportEventContestService.listContests', () => {
  it('reads the contests of an event that exists, each with its league\'s code and name', async () => {
    const { service, findContests } = setup(async () => undefined);

    await expect(service.listContests(EVENT_ID)).resolves.toEqual([{ id: 'c1', name: 'Sentry pick 6', status: ContestStatus.OPEN, league: LEAGUE, contestTemplate: CONTEST.contestTemplate, entryCount: 3, createdAt: CONTEST.createdAt }]);
    expect(findContests).toHaveBeenCalledWith(EVENT_ID);
  });

  it('leaves out a contest whose league was deleted after the contests were read', async () => {
    const { service } = setup(async () => undefined, []);

    await expect(service.listContests(EVENT_ID)).resolves.toEqual([]);
  });

  it('refuses an unknown event before reading any contest', async () => {
    const missing = new SportEventError('Sport event x was not found.', 'EVENT_NOT_FOUND', 404);
    const { service, findContests } = setup(async () => {
      throw missing;
    });

    await expect(service.listContests(EVENT_ID)).rejects.toBe(missing);
    expect(findContests).not.toHaveBeenCalled();
  });
});
